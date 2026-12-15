import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { resolvePlayerActorId, useAvatarStore } from '../game/avatarStore'
import { useGameStore } from '../game/gameStore'
import { useSocialStore } from '../game/socialStore'
import { resolveAssetName } from '../game/entityNames'
import { useT } from '../i18n'
import type { BuildingDefinition, InventoryItem, NearbyMonsterDefinition } from '../game/types'
import { resolveWorldLocationName } from '../game/ids'
import { CharacterAvatar } from './CharacterAvatar'
import { isImeComposingKeyEvent, Modal } from './Modal'
import { formatInteger, formatRemainingSeconds, formatValuation } from '../game/format'
import { calculateRealmInfo, serverExpToNextCap } from '../game/combatConstants'
import { gameClient } from '../network/gameClient'
import { ItemReference } from './ItemDisplay'
import { MonsterTooltipTarget } from './MonsterDisplay'
import { RealmBadge } from './RealmBadge'
import { ValuationHoverTarget } from './ValuationDisplay'
import {
  getBuildingBonusItems,
  getBuildingEffectScale,
  getBuildingUpgradeComparison,
  getBuildingSummaryBonusText,
  LINGTIAN_BUILDING_ID,
} from '../game/buildingCalculations'
import { resolveBuildingIconUrl } from '../game/buildingIcons'
import { isDongfuResidenceNodeId } from '../game/queueLocation'
import { LingtianSlotsSection } from './LingtianSlotsSection'

// 地点/NPC/建筑/怪物名称来自服务端数据，面板框架文本走 i18n。

/** 附近面板分类（由地图页顶部 Tab 传入） */
export type NearbyTab = 'monsters' | 'people' | 'buildings'

/** 建筑分组展示顺序（与配表 group 字段一致） */
const BUILDING_GROUP_ORDER = ['production', 'combat', 'other'] as const
const EMPTY_NEARBY_PLAYERS: ReturnType<typeof useSocialStore.getState>['nearbyPlayers'] = []

export function buildRequiredMaterialSignature(
  inventory: readonly InventoryItem[],
  requiredItemIds: ReadonlySet<string>,
): string {
  if (requiredItemIds.size === 0 || inventory.length === 0) return ''
  const totals = new Map<string, number>()
  for (let i = 0; i < inventory.length; i++) {
    const entry = inventory[i]
    if (!requiredItemIds.has(entry.itemId)) continue
    totals.set(entry.itemId, (totals.get(entry.itemId) ?? 0) + entry.amount)
  }
  if (totals.size === 0) return ''
  return [...totals.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id, amt]) => `${id}:${amt}`)
    .join('|')
}

export function parseRequiredMaterialSignature(signature: string): Map<string, number> {
  const map = new Map<string, number>()
  if (!signature) return map
  for (const part of signature.split('|')) {
    const colonIdx = part.lastIndexOf(':')
    if (colonIdx <= 0) continue
    const id = part.slice(0, colonIdx)
    const amt = Number(part.slice(colonIdx + 1))
    if (id && Number.isFinite(amt)) {
      map.set(id, amt)
    }
  }
  return map
}

/** 本人卡片底部境界徽章叶子组件：仅在人物页签挂载时局部订阅高频修为字段，隔绝怪物/建筑页签每帧重绘 */
const SelfNearbyRealmBadge = memo(function SelfNearbyRealmBadge({
  realmLevel,
}: {
  realmLevel: number
}): React.JSX.Element {
  const t = useT()
  const experience = useGameStore(state => state.stats.experience ?? 0)
  const expToNextLinggen = useGameStore(state => state.stats.expToNextLinggen)
  const selfRealmInfo = useMemo(
    () =>
      calculateRealmInfo(
        experience,
        realmLevel,
        serverExpToNextCap(expToNextLinggen, realmLevel),
      ),
    [experience, realmLevel, expToNextLinggen, t],
  )
  return <RealmBadge realmInfo={selfRealmInfo} />
})

const buildingGroupLabelKey = (group: string): string =>
  group === 'production' ? 'combat.nearby.groupProduction'
    : group === 'combat' ? 'combat.nearby.groupCombat'
      : 'combat.nearby.groupOther'

/** 百分比进度条（材料/工期双进度共用） */
const ProgressBar = ({ value }: { value: number }): React.JSX.Element => (
  <span className="building-progress-track">
    <span className="building-progress-fill" style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
  </span>
)

/**
 * 栖息生灵单卡片（普通怪 / 精英 / 领主共用模板）
 *
 * 卡片本体展示立绘、名称、等级与一行摘要；悬停浮层展开等级、生命层次、战力预算、气血、伤害与护甲明细。
 */
const MonsterCard = memo(function MonsterCard({ monster, intervalHint, isElite, isBoss }: {
  monster: NearbyMonsterDefinition
  /** 刷出节奏提示（精英/领主按每 N 战出现一次展示） */
  intervalHint?: string
  /** 精英生命层次标记（驱动紫金徽记与卡片描边） */
  isElite?: boolean
  /** 领主生命层次标记（驱动危险色徽记与卡片描边） */
  isBoss?: boolean
}): React.JSX.Element {
  const t = useT()

  const isActualBoss = isBoss || monster.rank === 'boss'
  const isActualElite = isElite || monster.rank === 'elite'
  const mark = isActualBoss ? t('combat.nearby.markBoss') : isActualElite ? t('combat.nearby.markElite') : (monster.visualSource || t('combat.nearby.markMonster'))
  const cardClassName = `nearby-card ${isActualBoss ? 'is-boss' : isActualElite ? 'is-elite' : 'is-monster'}`
  const summaryType = isActualBoss ? t('combat.nearby.titleBoss') : isActualElite ? t('combat.nearby.titleElite') : t('combat.nearby.titleMonster')

  return (
    <MonsterTooltipTarget
      intervalHint={intervalHint}
      isBoss={isActualBoss}
      isElite={isActualElite}
      monster={monster}
      placement="top"
    >
      <article className={cardClassName}>
        <span className="nearby-mark">
          <CharacterAvatar
            actorId={monster.monsterId}
            fallback={mark}
            name={monster.name}
            role="enemy"
          />
        </span>
        <div>
          <div className="nearby-monster-title">
            <strong>{monster.name}</strong>
            <span className="nearby-level-badge">Lv.{monster.level}</span>
          </div>
          <p>
            {t('combat.nearby.monsterSummary', { type: summaryType })}
          </p>
          {intervalHint && <small className="nearby-interval-hint">{intervalHint}</small>}
        </div>
      </article>
    </MonsterTooltipTarget>
  )
})

/**
 * 附近同域修士、生灵生态、NPC 与建筑列表面板 (NearbyPanel)
 * 怪物 / 人物 / 建筑 三个分类由地图页顶部 Tab 选择，通过 tab 属性传入；内容区纵向滚动。
 */
export const NearbyPanel = memo(function NearbyPanel({ tab }: { tab: NearbyTab }): React.JSX.Element {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const name = useGameStore(state => state.name)
  const world = useGameStore(state => state.world)
  const realmLevel = useGameStore(state => state.stats.realmLevel ?? 1)
  const buildingCatalog = useGameStore(state => state.buildings)
  const avatarId = useAvatarStore(state => state.avatarId)
  const isPeopleTab = tab === 'people'
  const nearbyPlayers = useSocialStore(state => (isPeopleTab ? state.nearbyPlayers : EMPTY_NEARBY_PLAYERS))
  const myValuation = useSocialStore(state => (isPeopleTab ? state.myValuation : 0))
  const myValuationBreakdown = useSocialStore(state => (isPeopleTab ? state.myValuationBreakdown : undefined))
  const requestPlayerCard = useSocialStore(state => state.requestPlayerCard)
  const [buildPickerOpen, setBuildPickerOpen] = useState(false)
  const [detailBuildingId, setDetailBuildingId] = useState<string | null>(null)
  const [contributeBuildingId, setContributeBuildingId] = useState<string | null>(null)
  const [contributeDraft, setContributeDraft] = useState<Record<string, number>>({})
  const [contributeConfirming, setContributeConfirming] = useState(false)

  const locationContextKey = `${playerId}\0${world.nodeId ?? ''}`
  const prevLocationContextRef = useRef(locationContextKey)
  useEffect(() => {
    if (prevLocationContextRef.current === locationContextKey) return
    prevLocationContextRef.current = locationContextKey
    setBuildPickerOpen(false)
    setDetailBuildingId(null)
    setContributeBuildingId(null)
    setContributeDraft({})
    setContributeConfirming(false)
  }, [locationContextKey])

  const monsters = world.monsters ?? []
  const eliteEnemies = world.eliteEnemies ?? []
  const bossEnemies = world.bossEnemies ?? []
  const eliteIds = useMemo(() => new Set(eliteEnemies.map(monster => monster.monsterId)), [eliteEnemies])
  const bossIds = useMemo(() => new Set(bossEnemies.map(monster => monster.monsterId)), [bossEnemies])
  const displayMonsters = useMemo(
    () => monsters.filter(monster => !eliteIds.has(monster.monsterId) && !bossIds.has(monster.monsterId) && monster.rank !== 'elite' && monster.rank !== 'boss'),
    [monsters, eliteIds, bossIds],
  )
  const hasMonsters = monsters.length > 0 || eliteEnemies.length > 0 || bossEnemies.length > 0
  const hasBudget = (world.maxBudget ?? 0) > 0
  const onEdge = world.edgeId !== null
  const isDongfuNode = Boolean(world.nodeId && isDongfuResidenceNodeId(world.nodeId))
  const nodeBuildings = world.nodeBuildings ?? []
  const lingtianBuildingLevel = nodeBuildings.find(b => b.entityId === LINGTIAN_BUILDING_ID)?.level ?? 0
  const buildableIds = world.buildableBuildingIds ?? null
  // 同节点在线修士来自服务端社交状态（含自己），这里排除自己后作为「附近修士」列表展示。
  const otherPlayers = nearbyPlayers.filter(player => player.playerId !== playerId)

  const detailBuilding = nodeBuildings.find(building => building.entityId === detailBuildingId) ?? null
  const contributeBuilding = nodeBuildings.find(building => building.entityId === contributeBuildingId) ?? null
  const contributeEntries = useMemo(
    () => (contributeBuilding?.materials ?? []).filter(entry => entry.required - entry.contributed > 0),
    [contributeBuilding],
  )
  const requiredContributeIds = useMemo(
    () => new Set(contributeEntries.map(entry => entry.itemId)),
    [contributeEntries],
  )
  const contributeMaterialSig = useGameStore(state =>
    contributeBuildingId !== null && requiredContributeIds.size > 0
      ? buildRequiredMaterialSignature(state.inventory, requiredContributeIds)
      : '',
  )
  // 背包所需建材存量（仅按所需建材标量签名解码，隔离灵石/战利品跳变触发的无关重绘）。
  const inventoryAmounts = useMemo(
    () => parseRequiredMaterialSignature(contributeMaterialSig),
    [contributeMaterialSig],
  )

  // 建造候选：节点可建列表（buildableList/buildableTemplate 下发）∩ 建筑目录，
  // 排除已存在同类与未解锁图鉴的建筑（未达所需境界不出现在候选列表中）。null = 该节点不可建造（隐藏加号卡）。
  const buildCandidates = useMemo(() => {
    if (buildableIds === null) return []
    const occupied = new Set(nodeBuildings.map(building => building.entityId))
    return buildableIds
      .map(id => buildingCatalog.find(definition => definition.buildingId === id))
      .filter((definition): definition is BuildingDefinition =>
        definition !== undefined
        && !occupied.has(definition.buildingId)
        && (definition.availableNodeIds == null
          || definition.availableNodeIds.length === 0
          || (world.nodeId !== null && definition.availableNodeIds.includes(world.nodeId)))
        && realmLevel >= definition.requiredRealmLevel)
      .map(definition => ({ definition, locked: false }))
  }, [buildableIds, nodeBuildings, buildingCatalog, realmLevel, world.nodeId])

  const contributeTotal = contributeEntries.reduce((sum, entry) => sum + (contributeDraft[entry.itemId] ?? 0), 0)

  const handleBuild = (definition: BuildingDefinition) => {
    gameClient.sendCommand('building.build', { buildingId: definition.buildingId })
    setBuildPickerOpen(false)
  }

  const openContribute = (buildingId: string) => {
    setContributeDraft({})
    setContributeConfirming(false)
    setContributeBuildingId(buildingId)
  }

  const closeContribute = () => {
    setContributeBuildingId(null)
    setContributeDraft({})
    setContributeConfirming(false)
  }

  const submitContribute = () => {
    if (!contributeBuilding) return
    const materials = Object.fromEntries(
      contributeEntries
        .map(entry => [entry.itemId, contributeDraft[entry.itemId] ?? 0])
        .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0))
    if (Object.keys(materials).length === 0) return
    gameClient.sendCommand('building.contribute', { buildingId: contributeBuilding.entityId, materials })
    closeContribute()
  }

  return (
    <div className="nearby-layout">
      <header className="nearby-heading">
        <span>{t('combat.nearby.currentLocation')}</span>
        <div className="nearby-heading-row">
          <h3>{resolveWorldLocationName(world)}</h3>
          {hasBudget && (
            <span className="nearby-budget-pill">
              {t('combat.nearby.dangerBudget')} {formatInteger(world.minBudget ?? 0)} ~ {formatInteger(world.maxBudget ?? 0)}
            </span>
          )}
        </div>
      </header>

      <div className="nearby-scroll">
        {tab === 'monsters' && (
          <section className="nearby-section">
            <div className="nearby-grid">
              {displayMonsters.map(monster => (
                <MonsterCard key={monster.monsterId} monster={monster} />
              ))}
              {eliteEnemies.map(monster => (
                <MonsterCard
                  key={`elite-${monster.monsterId}`}
                  monster={monster}
                  isElite
                  intervalHint={t('combat.nearby.eliteIntervalHint', { count: (world.eliteInterval && world.eliteInterval > 0) ? world.eliteInterval : 5 })}
                />
              ))}
              {bossEnemies.map(monster => (
                <MonsterCard
                  key={`boss-${monster.monsterId}`}
                  monster={monster}
                  isBoss
                  intervalHint={t('combat.nearby.bossIntervalHint', { count: (world.bossInterval && world.bossInterval > 0) ? world.bossInterval : 20 })}
                />
              ))}
              {!hasMonsters && <p className="nearby-empty">{t('combat.nearby.noMonsters')}</p>}
            </div>
          </section>
        )}

        {tab === 'people' && (
          <>
            <section className="nearby-section">
              <h4>{t('combat.nearby.npcsHeading')}</h4>
              <div className="nearby-grid">
                {world.npcs.map(entity => (
                  <article className="nearby-card is-npc" key={entity.entityId}>
                    <span className="nearby-mark">{t('combat.nearby.markNpc')}</span>
                    <div>
                      <strong>{entity.name}</strong>
                      <p>{entity.description}</p>
                      <small>{entity.effect}</small>
                    </div>
                  </article>
                ))}
                {world.npcs.length === 0 && <p className="nearby-empty">{t('combat.nearby.noNpcs')}</p>}
              </div>
            </section>

            <section className="nearby-section">
              <h4>{t('combat.nearby.playersHeading')}</h4>
              <div className="nearby-grid">
                <article
                  aria-label={`${name} · ${t('social.card.viewDetail')}`}
                  className="nearby-card is-player is-interactive"
                  onClick={() => playerId && requestPlayerCard(playerId)}
                  onKeyDown={e => {
                    if (e.target !== e.currentTarget || isImeComposingKeyEvent(e)) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      if (playerId) requestPlayerCard(playerId)
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  title={t('social.card.viewDetail')}
                >
                  <div className="nearby-card-self-ribbon" aria-label={t('combat.nearby.isSelf')}>
                    <span>{t('combat.nearby.isSelf')}</span>
                  </div>
                  {/* 上部 80%：左 40% 形象，右 60% 名字与道行 */}
                  <div className="nearby-player-top">
                    <div className="nearby-player-avatar-cell">
                      <CharacterAvatar actorId={resolvePlayerActorId(avatarId)} name={name} role="player" />
                    </div>
                    <div className="nearby-player-info-cell">
                      <strong className="nearby-player-name">{name}</strong>
                      <ValuationHoverTarget breakdown={myValuationBreakdown} valuation={myValuation ?? 0}>
                        <div className="nearby-player-valuation" style={{ cursor: 'help' }}>
                          {t('social.card.valuation')}: <span className="tone-gold">{formatValuation(myValuation ?? 0)}</span>
                        </div>
                      </ValuationHoverTarget>
                    </div>
                  </div>
                  {/* 下部 20%：三段式牌匾 */}
                  <div className="nearby-player-bottom">
                    <SelfNearbyRealmBadge realmLevel={realmLevel} />
                  </div>
                </article>
                {otherPlayers.map(player => {
                  const playerRealmInfo = calculateRealmInfo(0, player.realmLevel ?? 1)
                  return (
                    <article
                      aria-label={`${player.displayName} · ${t('social.card.viewDetail')}`}
                      className="nearby-card is-player is-interactive"
                      key={player.playerId}
                      onClick={() => requestPlayerCard(player.playerId)}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || isImeComposingKeyEvent(e)) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          requestPlayerCard(player.playerId)
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      title={t('social.card.viewDetail')}
                    >
                      {/* 上部 80%：左 40% 形象，右 60% 名字与道行及操作 */}
                      <div className="nearby-player-top">
                        <div className="nearby-player-avatar-cell">
                          <CharacterAvatar actorId={resolvePlayerActorId(player.avatar)} name={player.displayName} role="player" />
                        </div>
                        <div className="nearby-player-info-cell">
                          <strong className="nearby-player-name">{player.displayName}</strong>
                          <ValuationHoverTarget breakdown={player.valuationBreakdown} valuation={player.valuation ?? 0}>
                            <div className="nearby-player-valuation" style={{ cursor: 'help' }}>
                              {t('social.card.valuation')}: <span className="tone-gold">{formatValuation(player.valuation ?? 0)}</span>
                            </div>
                          </ValuationHoverTarget>
                          <div className="nearby-player-actions" onClick={e => e.stopPropagation()}>
                            <button
                              onClick={() => gameClient.sendSocialAction('friend.request', player.playerId)}
                              type="button"
                            >{t('combat.chat.addFriendAction')}</button>
                            <button
                              onClick={() => gameClient.sendSocialAction('party.invite', player.playerId)}
                              type="button"
                            >{t('combat.chat.partyInvite')}</button>
                          </div>
                        </div>
                      </div>
                      {/* 下部 20%：三段式牌匾 */}
                      <div className="nearby-player-bottom">
                        <RealmBadge realmInfo={playerRealmInfo} />
                      </div>
                    </article>
                  )
                })}
                {otherPlayers.length === 0 && <p className="nearby-empty">{t('combat.nearby.noPlayers')}</p>}
              </div>
            </section>
          </>
        )}

        {tab === 'buildings' && (
          <section className="nearby-section">
            <div className="nearby-grid">
              {world.buildings.map(entity => (
                <article className="nearby-card is-building" key={entity.entityId}>
                  <span className="nearby-mark">
                    {resolveBuildingIconUrl(entity.entityId) ? (
                      <img decoding="async"
                        alt={entity.name}
                        className="nearby-building-thumb"
                        loading="lazy"
                        src={resolveBuildingIconUrl(entity.entityId)}
                      />
                    ) : (
                      t('combat.nearby.markBuilding')
                    )}
                  </span>
                  <div>
                    <strong>{entity.name}</strong>
                    <p>{entity.description}</p>
                    <small>{entity.effect}</small>
                  </div>
                </article>
              ))}
              {nodeBuildings.map(building => {
                const definition = buildingCatalog.find(d => d.buildingId === building.entityId)
                const bonusSummary = getBuildingSummaryBonusText(definition, building.level, (key, def) => t(key) || def, world.nodeId)
                const isLingtian = building.entityId === LINGTIAN_BUILDING_ID
                const noCrowdDecay = isDongfuNode || isLingtian
                const isOverloaded = !noCrowdDecay && (building.activeUsers > building.capacity || building.efficiency < 1)
                const isConstructing = building.level === 0 && building.targetLevel > 0
                const isUpgrading = building.level > 0 && building.targetLevel > 0
                return (
                  <button
                    className="nearby-card is-building is-player-building"
                    key={building.entityId}
                    onClick={() => setDetailBuildingId(building.entityId)}
                    type="button"
                  >
                    {isConstructing && (
                      <span className="building-corner-badge is-constructing">
                        {t('combat.nearby.buildingConstructing')}
                      </span>
                    )}
                    {isUpgrading && (
                      <span className="building-corner-badge is-upgrading">
                        {t('combat.nearby.buildingUpgradingShort')}
                      </span>
                    )}
                    <span className="nearby-mark">
                      {resolveBuildingIconUrl(building.entityId) ? (
                        <img decoding="async"
                          alt={building.name}
                          className="nearby-building-thumb"
                          loading="lazy"
                          src={resolveBuildingIconUrl(building.entityId)}
                        />
                      ) : (
                        t('combat.nearby.markBuilding')
                      )}
                    </span>
                    <div>
                      <div className="nearby-monster-title">
                        <strong>{building.name}</strong>
                        {building.level > 0 && (
                          <span className="nearby-level-badge">
                            {isUpgrading
                              ? `${t('combat.nearby.buildingLevelValue', { level: building.level })} → Lv.${building.targetLevel}`
                              : t('combat.nearby.buildingLevelValue', { level: building.level })}
                          </span>
                        )}
                      </div>
                      {bonusSummary ? (
                        <div className="building-card-bonus">
                          <span className={`building-card-bonus-tag ${building.level <= 0 ? 'is-pending' : ''}`}>
                            {bonusSummary}
                          </span>
                        </div>
                      ) : (
                        <small>{building.effect}</small>
                      )}
                      <small className="building-usage">
                        {noCrowdDecay ? (
                          <span>{t(isLingtian ? 'combat.nearby.buildingLingtianExclusive' : 'combat.nearby.buildingDongfuExclusive')}</span>
                        ) : (
                          <span>{t('combat.nearby.buildingUsage', { users: formatInteger(building.activeUsers), capacity: formatInteger(building.capacity) })}</span>
                        )}
                        <span className={isOverloaded ? 'building-usage-overload' : 'building-usage-idle'}>
                          {isOverloaded
                            ? t('combat.nearby.buildingEfficiencyReduced', { percent: Math.round(building.efficiency * 100) })
                            : t('combat.nearby.buildingEfficiencyFull')}
                        </span>
                      </small>
                      {building.targetLevel > 0 && (
                        <div className="building-card-progress-wrapper">
                          <div className="building-card-progress-info">
                            <span>
                              {t('combat.nearby.buildingProgressSummary', {
                                material: Math.round(building.materialProgress * 100),
                                time: Math.round(building.timeProgress * 100),
                                timeText: building.requiredSeconds > 0
                                  ? ` (${formatRemainingSeconds(building.elapsedSeconds)}/${formatRemainingSeconds(building.requiredSeconds)})`
                                  : '',
                              })}
                            </span>
                            {building.materialProgress < 1 && (
                              <span className="building-card-progress-hint">
                                {t('combat.nearby.buildingNeedMaterials')}
                              </span>
                            )}
                          </div>
                          <span className="building-card-progress">
                            <ProgressBar value={building.buildProgress} />
                          </span>
                        </div>
                      )}
                    </div>
                  </button>
                )
              })}
              {!onEdge && buildableIds !== null && buildableIds.length > 0 && (
                <button
                  aria-label={t('combat.nearby.buildAdd')}
                  className="nearby-card nearby-card--add"
                  onClick={() => setBuildPickerOpen(true)}
                  title={t('combat.nearby.buildAdd')}
                  type="button"
                >
                  <span className="nearby-add-glyph" aria-hidden="true">＋</span>
                </button>
              )}
            </div>
            {!onEdge && (
              <LingtianSlotsSection lingtianLevel={lingtianBuildingLevel} nodeId={world.nodeId} />
            )}
          </section>
        )}
      </div>

      {buildPickerOpen && (
        <Modal
          className="build-picker-modal"
          labelledBy="build-picker-title"
          onClose={() => setBuildPickerOpen(false)}
          open
          size="medium"
        >
          <header className="build-picker-header">
            <h2 id="build-picker-title">{t('combat.nearby.buildPickerTitle')}</h2>
          </header>
          <div className="build-picker-list">
            {BUILDING_GROUP_ORDER.map(group => {
              const entries = buildCandidates.filter(candidate => candidate.definition.group === group)
              if (entries.length === 0) return null
              return (
                <section className="build-picker-group" key={group}>
                  <h4>{t(buildingGroupLabelKey(group))}</h4>
                  {entries.map(({ definition, locked }) => (
                    <button
                      className={`nearby-card is-building build-picker-item ${locked ? 'is-locked' : ''}`}
                      disabled={locked}
                      key={definition.buildingId}
                      onClick={() => handleBuild(definition)}
                      type="button"
                    >
                      <span className="nearby-mark">
                        {resolveBuildingIconUrl(definition.buildingId) ? (
                          <img decoding="async"
                            alt={definition.name}
                            className="nearby-building-thumb"
                            loading="lazy"
                            src={resolveBuildingIconUrl(definition.buildingId)}
                          />
                        ) : (
                          t('combat.nearby.markBuilding')
                        )}
                      </span>
                      <div>
                        <strong>{definition.name}</strong>
                        <p>{definition.description}</p>
                        <small>
                          {locked
                            ? t('combat.nearby.buildingLocked', { level: definition.requiredRealmLevel })
                            : definition.effect}
                        </small>
                      </div>
                    </button>
                  ))}
                </section>
              )
            })}
            {buildCandidates.length === 0 && (
              <p className="nearby-empty">{t('combat.nearby.buildEmpty')}</p>
            )}
          </div>
        </Modal>
      )}

      {detailBuilding && (() => {
        const definition = buildingCatalog.find(d => d.buildingId === detailBuilding.entityId)
        const isUpgrading = detailBuilding.targetLevel > 0
        const targetLevel = isUpgrading ? detailBuilding.targetLevel : detailBuilding.level + 1
        const bonusItems = getBuildingBonusItems(definition, detailBuilding.level, (key, def) => t(key) || def, world.nodeId)
        const comparisonRows = getBuildingUpgradeComparison(definition, detailBuilding.level, targetLevel, (key, def) => t(key) || def, world.nodeId)
        const isLingtian = detailBuilding.entityId === LINGTIAN_BUILDING_ID
        const isScaledResidence = getBuildingEffectScale(world.nodeId, detailBuilding.entityId) < 1
        const noCrowdDecay = isDongfuNode || isLingtian
        const isOverloaded = !noCrowdDecay && (detailBuilding.activeUsers > detailBuilding.capacity || detailBuilding.efficiency < 1)
        const efficiencyPercent = Math.round(detailBuilding.efficiency * 100)
        const overUsers = Math.max(0, Math.round(detailBuilding.activeUsers - detailBuilding.capacity))

        return (
          <Modal
            className="building-detail-modal"
            labelledBy="building-detail-title"
            onClose={() => setDetailBuildingId(null)}
            open
            size="medium"
          >
            <header className="build-picker-header">
              <h2 id="building-detail-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {resolveBuildingIconUrl(detailBuilding.entityId) && (
                  <img decoding="async"
                    alt={detailBuilding.name}
                    className="nearby-building-thumb"
                    src={resolveBuildingIconUrl(detailBuilding.entityId)}
                    style={{ width: 28, height: 28, objectFit: 'contain' }}
                  />
                )}
                <span>{detailBuilding.name}</span>
                <span className="nearby-level-badge">
                  {detailBuilding.level > 0
                    ? t('combat.nearby.buildingLevelValue', { level: detailBuilding.level })
                    : t('combat.nearby.buildingConstructing')}
                </span>
              </h2>
            </header>

            <div className="building-detail-body">
              {/* 一、信息 */}
              <section className="building-section-card">
                <h4 className="building-section-title">{t('combat.nearby.buildingSectionInfo')}</h4>
                <p className="building-desc">{detailBuilding.description}</p>
                <div className="building-bonuses-current">
                  <span className="building-bonus-title">{t('combat.nearby.buildingCurrentBonus')}: </span>
                  {bonusItems.length > 0 && detailBuilding.level > 0 ? (
                    <div className="building-bonus-tags">
                      {bonusItems.map(item => (
                        <span className={`building-bonus-pill pill-tone--${item.tone}`} key={item.key}>
                          <span className="capsule-label">{item.label}</span>
                          <span className="underlined-value">{item.valueText}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <small className="building-bonus-empty">{t(detailBuilding.level > 0 ? 'combat.nearby.buildingNoAttributeBonus' : 'combat.nearby.buildingBonusNone')}</small>
                  )}
                </div>
                {isScaledResidence && (
                  <small className="building-load-hint" style={{ marginTop: 6, display: 'block' }}>
                    {t('combat.nearby.buildingResidenceScaleHint')}
                  </small>
                )}
                {isLingtian && (
                  <small className="building-load-hint" style={{ marginTop: 6, display: 'block' }}>
                    {t('combat.nearby.buildingLingtianFormulaHint')}
                  </small>
                )}
              </section>

              {/* 二、升级 */}
              <section className="building-section-card">
                <div className="building-section-header-row">
                  <h4 className="building-section-title">{t('combat.nearby.buildingSectionUpgrade')}</h4>
                  {isUpgrading && (
                    <span className="building-tag-upgrading">
                      {detailBuilding.level > 0
                        ? t('combat.nearby.buildingUpgrading', { level: detailBuilding.targetLevel })
                        : t('combat.nearby.buildingConstructing')}
                    </span>
                  )}
                </div>

                <div className="building-upgrade-box">
                  <div className="breakthrough-modal-realm building-upgrade-level-jump">
                    <span>{detailBuilding.level > 0 ? `Lv.${detailBuilding.level}` : t('combat.nearby.buildingConstructing')}</span>
                    <span aria-hidden="true" className="breakthrough-modal-realm-arrow">→</span>
                    <strong>Lv.{targetLevel}</strong>
                  </div>

                  {comparisonRows.length > 0 ? (
                    <ul className="breakthrough-modal-attrs building-upgrade-attrs">
                      {comparisonRows.map(row => (
                        <li className={`breakthrough-modal-row pill-tone--${row.tone}`} key={row.key}>
                          <span className="breakthrough-modal-row-label">{row.label}</span>
                          <span className="breakthrough-modal-row-before">{row.before}</span>
                          <span aria-hidden="true" className="breakthrough-modal-row-arrow underlined-value">→</span>
                          <span className="breakthrough-modal-row-after underlined-value">{row.after}</span>
                          <span className="breakthrough-modal-row-gain underlined-value">
                            {row.delta.startsWith('+') || row.delta.startsWith('-') ? row.delta : `+${row.delta}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="breakthrough-modal-empty">{t('combat.nearby.buildingEffectNone')}</p>
                  )}
                </div>

                {isUpgrading ? (
                  <div className="building-construction-panel">
                    <div className="building-progress-row">
                      <div className="building-progress-meta">
                        <span>{t('combat.nearby.buildingMaterialProgress', { percent: Math.round(detailBuilding.materialProgress * 100) })}</span>
                      </div>
                      <ProgressBar value={detailBuilding.materialProgress} />
                    </div>
                    <div className="building-progress-row">
                      <div className="building-progress-meta">
                        <span>{t('combat.nearby.buildingTimeProgress', { percent: Math.round(detailBuilding.timeProgress * 100) })}</span>
                        {detailBuilding.requiredSeconds > 0 && (
                          <span className="underlined-value building-progress-time">
                            {formatRemainingSeconds(detailBuilding.elapsedSeconds)} / {formatRemainingSeconds(detailBuilding.requiredSeconds)}
                          </span>
                        )}
                      </div>
                      <ProgressBar value={detailBuilding.timeProgress} />
                    </div>
                    {detailBuilding.materials.length > 0 && (
                      <ul className="building-materials">
                        {detailBuilding.materials.map(material => (
                          <li key={material.itemId}>
                            <ItemReference
                              amount={material.required}
                              itemId={material.itemId}
                              valueContent={
                                <span className="underlined-value">
                                  {formatInteger(material.contributed)} / {formatInteger(material.required)}
                                </span>
                              }
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    <button
                      className="building-action-btn"
                      onClick={() => openContribute(detailBuilding.entityId)}
                      type="button"
                    >
                      {t('combat.nearby.buildingContribute')}
                    </button>
                  </div>
                ) : (
                  detailBuilding.level > 0 && (
                    <div className="building-upgrade-action-row">
                      <button
                        className="building-action-btn"
                        onClick={() => gameClient.sendCommand('building.upgrade', { buildingId: detailBuilding.entityId })}
                        type="button"
                      >
                        {t('combat.nearby.buildingUpgrade')}
                      </button>
                    </div>
                  )
                )}
              </section>

              {/* 三、负载 */}
              <section className="building-section-card">
                <h4 className="building-section-title">{t('combat.nearby.buildingSectionLoad')}</h4>
                {noCrowdDecay ? (
                  <div className="building-load-status-bar is-normal">
                    <p>{t(isLingtian ? 'combat.nearby.buildingLingtianNoCrowdDesc' : 'combat.nearby.buildingDongfuNoCrowdDesc')}</p>
                  </div>
                ) : (
                  <>
                    <div className="building-load-grid">
                      <div className="building-load-item">
                        <span className="building-load-item-label">{t('combat.nearby.buildingCapacityDesc')}</span>
                        <span className="building-load-item-value">
                          <strong>{formatInteger(detailBuilding.activeUsers)}</strong>
                          <span className="building-load-sep">/</span>
                          <span>{t('combat.nearby.peopleCount', { count: formatInteger(detailBuilding.capacity) })}</span>
                        </span>
                      </div>
                      <div className="building-load-item">
                        <span className="building-load-item-label">{t('combat.nearby.buildingEfficiencyLabel')}</span>
                        <span className={`building-load-item-value ${isOverloaded ? 'is-overload' : 'is-normal'}`}>
                          <strong>{isOverloaded ? t('combat.nearby.buildingEfficiencyReduced', { percent: efficiencyPercent }) : t('combat.nearby.buildingEfficiencyFull')}</strong>
                        </span>
                      </div>
                    </div>

                    <div className={`building-load-status-bar ${isOverloaded ? 'is-overload' : 'is-normal'}`}>
                      {isOverloaded ? (
                        <p>
                          {t('combat.nearby.buildingEfficiencyReducedDesc', {
                            overUsers: formatInteger(overUsers),
                            percent: efficiencyPercent,
                          })}
                        </p>
                      ) : (
                        <p>{t('combat.nearby.buildingEfficiencyNormalDesc')}</p>
                      )}
                    </div>
                    <small className="building-load-hint">{t('combat.nearby.buildingLoadHint')}</small>
                  </>
                )}
              </section>
            </div>
          </Modal>
        )
      })()}

      {contributeBuilding && (
        <Modal
          className="building-detail-modal"
          labelledBy="building-contribute-title"
          onClose={closeContribute}
          open
          size="medium"
        >
          <header className="build-picker-header">
            <h2 id="building-contribute-title">
              {t('combat.nearby.contributeTitle', { name: contributeBuilding.name })}
            </h2>
          </header>
          <div className="building-detail-body">
            <p className="contribute-hint">{t('combat.nearby.contributeHint')}</p>
            <ul className="building-materials contribute-list">
              {contributeEntries.map(entry => {
                const remaining = Math.max(0, Math.floor(entry.required - entry.contributed))
                const owned = Math.floor(inventoryAmounts.get(entry.itemId) ?? 0)
                const max = Math.min(remaining, owned)
                const draft = contributeDraft[entry.itemId] ?? 0
                return (
                  <li key={entry.itemId}>
                    <ItemReference itemId={entry.itemId} />
                    <small>
                      {t('combat.nearby.contributeOwned', { amount: formatInteger(owned) })}
                      {' · '}
                      {t('combat.nearby.contributeNeed', { amount: formatInteger(remaining) })}
                    </small>
                    <input
                      aria-label={resolveAssetName(t, entry.itemId)}
                      max={max}
                      min={0}
                      onChange={event => {
                        const raw = Number(event.target.value)
                        const parsed = Number.isFinite(raw) ? Math.floor(raw) : 0
                        setContributeDraft(previous => ({
                          ...previous,
                          [entry.itemId]: Math.max(0, Math.min(max, parsed)),
                        }))
                      }}
                      step={1}
                      type="number"
                      value={draft}
                    />
                  </li>
                )
              })}
            </ul>
            {!contributeConfirming ? (
              <button
                className="building-action-btn"
                disabled={contributeTotal <= 0}
                onClick={() => setContributeConfirming(true)}
                type="button"
              >{t('combat.nearby.contributeSubmit')}</button>
            ) : (
              <div className="contribute-confirm-row">
                <button
                  className="building-action-btn is-confirm"
                  onClick={submitContribute}
                  type="button"
                >{t('combat.nearby.contributeConfirm')}</button>
                <button
                  className="building-action-btn is-cancel"
                  onClick={() => setContributeConfirming(false)}
                  type="button"
                >{t('combat.nearby.contributeCancel')}</button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
})
