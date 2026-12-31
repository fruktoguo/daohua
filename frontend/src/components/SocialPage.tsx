import { featureLevel, unlock } from '../game/featureGuide'
import { ZongmenPage } from './ZongmenPage'
import { DongfuPage } from './DongfuPage'
import { GuidePage } from './GuidePage'
import { RichTemplateText } from './EntityReference'
import { DouDiZhuTable } from './doudizhu/DouDiZhuTable'
import { ArenaPage } from '../arena/ArenaPage'
import { DOUDIZHU_TIERS, getDouDiZhuTierMeta } from './doudizhu/doudizhuRules'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import { copyTextToClipboard } from '../utils/clipboard'
import { occupiedPartySeats, PARTY_OPEN_SLOTS_DEFAULT, PARTY_OPEN_SLOTS_MAX, PARTY_OPEN_SLOTS_MIN, useSocialStore } from '../game/socialStore'
import { formatValuation } from '../game/format'
import { calculateRealmInfo } from '../game/combatConstants'
import { getDifficultyBracket } from '../game/combatDifficulty'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import { isResidenceNodeId, isWorldNodePerceived } from '../game/queueLocation'
import {
  MAX_DUNGEON_DIFFICULTY,
  TILI_MAX,
  getDefaultDifficultyForMode,
  getDungeonDifficultiesByMode,
  getDungeonDifficultyMeta,
  getDungeonEnergyCost,
  getDungeonMode,
  type DungeonMode,
} from '../game/dungeonRules'
import { useI18nStore, useT, type TFunction } from '../i18n'
import { requestJson } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import { PartyActivityKind, type PartyActivityKind as PartyActivityKindType, type PartyMemberDto, type PartyProfileDto } from '../network/protocol'
import { useUiStore } from '../uiStore'
import { resolvePlayerActorId } from '../game/avatarStore'
import { CharacterAvatar } from './CharacterAvatar'
import { ConfirmDialog } from './ConfirmDialog'
import { DropdownSelect } from './DropdownSelect'
import { ActionLoadoutGroup, showActionLoadout, useActionLoadoutGroup } from './ActionLoadoutSelect'
import { Icon } from './Icon'
import { FloatingPopover, FloatingTooltip, type FloatingPlacement } from './FloatingPopover'
import { isImeComposingKeyEvent, Modal } from './Modal'
import { OptionToggle, type OptionToggleOption } from './OptionToggle'
import { PresenceBadge } from './PresenceBadge'
import { UnitNumber } from './UnitNumber'
import { ValuationHoverTarget } from './ValuationDisplay'
import { ItemIcon } from './ItemDisplay'
import type { RespawnPolicy } from '../game/types'
import { buildPartyChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
/** 队伍目标类型的固定选项集（协议值 + i18n 键后缀）：不限 + 讨伐/秘境/历练/修炼 + 五门技艺 */
const ACTIVITY_OPTIONS: readonly PartyActivityKindType[] = [
  PartyActivityKind.Any,
  PartyActivityKind.Combat,
  PartyActivityKind.Dungeon,
  PartyActivityKind.Exploration,
  PartyActivityKind.Cultivation,
  PartyActivityKind.Alchemy,
  PartyActivityKind.Forging,
  PartyActivityKind.Talisman,
  PartyActivityKind.Formation,
  PartyActivityKind.Enhancement,
]

/** 队伍秘境连刷把数下拉固定选项（-1 表示刷至体力耗尽） */
const DUNGEON_REPEAT_OPTIONS: readonly number[] = [-1, 1, 3, 5, 10]

/** 队伍档案表单通用形态 */
interface PartyProfileFormState {
  activityKind: PartyActivityKindType
  nodeId: string
  minValuation: string
  isPublic: boolean
  difficulty: number
  dungeonId: string
  dungeonRepeatCount: number
}

/** 道行门槛输入框解析：空串/0 视为不设门槛（协议约定 minValuation=0），负数与非法输入钳制为 0。 */
function parseMinValuation(raw: string): number {
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 节点显示名解析：nodeId 为空或未知时显示「不限」；nodeNames 为 nodeId →「区域 · 地点」标签。 */
function nodeLabel(nodeId: string, nodeNames: ReadonlyMap<string, string>, anyLabel: string, t: TFunction): string {
  if (!nodeId) return anyLabel
  const known = nodeNames.get(nodeId)
  if (known) return known
  if (nodeId.startsWith('node.zongmen.')) return t('social.zongmen.residenceLabel')
  if (nodeId.startsWith('node.dongfu.')) return t('social.dongfu.residenceLabel')
  return resolveLocalizedEntityName(t, 'location', nodeId)
}

/** 表单默认目标节点：位于私有驻地时取挂靠大地图锚点；行进在边上时回落「不限」。 */
function useDefaultNodeId(): string {
  return useGameStore(state => state.world.anchorNodeId ?? state.world.nodeId) ?? ''
}

/** 表单节点字段默认值口径：activityKind 固定讨伐，nodeId 跟随玩家当前节点。 */
const DEFAULT_PROFILE_FORM: Omit<PartyProfileFormState, 'nodeId'> = {
  activityKind: PartyActivityKind.Combat as PartyActivityKindType,
  minValuation: '',
  isPublic: true,
  difficulty: 0,
  dungeonId: '',
  dungeonRepeatCount: -1,
}

/**
 * 目标节点「跟随当前位置」表单态：返回 {value, onChange} 直接对接 PartyProfileFields。
 * 用户未手动选择过节点时展示并提交玩家当前节点（挂载瞬间可能在途中/快照未装载，
 * 初始值会停在空串，不能用 useState 一次性固化）；手动选择（含「不限」）后以手选值为准。
 */
function useCurrentNodeField(form: PartyProfileFormState,
  setForm: (next: PartyProfileFormState) => void,
): { nodeId: string; onChange: (next: PartyProfileFormState) => void } {
  const defaultNodeId = useDefaultNodeId()
  const [touched, setTouched] = useState(false)
  const nodeId = touched || form.activityKind === PartyActivityKind.Dungeon ? form.nodeId : defaultNodeId
  const onChange = (next: PartyProfileFormState): void => {
    // 秘境模式由秘境绑定节点，其余模式手选回当前节点视为恢复跟随
    setTouched(next.activityKind === PartyActivityKind.Dungeon || next.nodeId !== defaultNodeId)
    setForm(next)
  }
  return { nodeId, onChange }
}

/** 目标类型/区域/地点/门槛的选择器行：无队伍三表单与队长编辑共用同一组控件。 */
const PartyProfileFields = memo(function PartyProfileFields({
  value,
  onChange,
  showPublic = false,
  isFilterMode = false,
}: {
  value: PartyProfileFormState
  onChange: (next: PartyProfileFormState) => void
  showPublic?: boolean
  isFilterMode?: boolean
}): React.JSX.Element {
  const t = useT()
  const maps = useGameStore(state => state.maps)
  const dungeons = useGameStore(state => state.dungeons)
  const consciousnessLevel = useGameStore(state =>
    resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0),
  )
  const currentWorldNodeId = useGameStore(state => state.world?.anchorNodeId ?? state.world?.nodeId ?? null)
  const perceivedMaps = useMemo(() => (
    maps
      .map(map => ({
        ...map,
        nodes: map.nodes.filter(node =>
          node.nodeId === value.nodeId
          || (!isResidenceNodeId(node.nodeId) && isWorldNodePerceived(node, consciousnessLevel, currentWorldNodeId)),
        ),
      }))
      .filter(map => map.nodes.length > 0)
  ), [consciousnessLevel, currentWorldNodeId, maps, value.nodeId])
  const level = useGameStore(featureLevel)
  const isDungeon = value.activityKind === PartyActivityKind.Dungeon
  // 区域选项：不限 + 全部地图区域。
  const regionOptions = useMemo(() => [
    { id: '', label: t('social.field.anyRegion') },
    ...perceivedMaps.map(map => ({ id: map.mapId, label: resolveLocalizedEntityName(t, 'location', map.mapId, map.name) })),
  ], [perceivedMaps, t])
  // 区域为派生态：由当前 nodeId 反查所属地图（不限/未知节点 → 空串即「不限」）。
  const regionId = useMemo(
    () => perceivedMaps.find(map => map.nodes.some(node => node.nodeId === value.nodeId))?.mapId ?? '',
    [perceivedMaps, value.nodeId],
  )
  // 地点选项随区域级联：不限区域只给「不限」（协议无区域级任意节点语义）；
  // 选定区域后列该区域节点，切换区域时由 onSelect 自动落到首节点。
  const nodeOptions = useMemo(() => {
    const region = perceivedMaps.find(map => map.mapId === regionId)
    if (!region) return [{ id: '', label: t('social.field.anyNode') }]
    return region.nodes.map(node => ({
      id: node.nodeId,
      label: resolveLocalizedEntityName(t, 'location', node.nodeId, node.name),
    }))
  }, [perceivedMaps, regionId, t])
  const dungeonOptions = useMemo(() => {
    const base = dungeons.map(dg => ({
      id: dg.dungeonId,
      label: resolveLocalizedEntityName(t, 'dungeon', dg.dungeonId, dg.name),
    }))
    if (isFilterMode) return [{ id: '', label: t('social.field.anyNode') }, ...base]
    return base
  }, [dungeons, isFilterMode, t])
  const currentDungeonMode = getDungeonMode(value.difficulty ?? 0)
  const dungeonModeOptions = useMemo(() => [
    { id: 'virtual', label: t('combat.dungeon.mode.virtual') },
    { id: 'reality', label: t('combat.dungeon.mode.reality') },
  ], [t])
  const dungeonDifficultyOptions = useMemo(
    () => getDungeonDifficultiesByMode(currentDungeonMode).map(meta => ({
      id: String(meta.level),
      label: t('social.dungeon.lobbyDiffCost', {
        difficulty: t(`combat.dungeon.difficulty.${meta.key}`),
        cost: meta.energyCost,
      }),
    })),
    [currentDungeonMode, t],
  )
  const dungeonRepeatOptions = useMemo(
    () => DUNGEON_REPEAT_OPTIONS.map(n => ({
      id: String(n),
      label: n === -1 ? t('social.field.dungeonRepeatInfinite') : t('social.field.dungeonRepeatCount', { count: n }),
    })),
    [t],
  )

  const handleActivityChange = (nextKind: PartyActivityKindType): void => {
    if (nextKind === PartyActivityKind.Dungeon) {
      const targetDungeon = dungeons.find(d => d.dungeonId === value.dungeonId) ?? (isFilterMode ? undefined : dungeons[0])
      onChange({
        ...value,
        activityKind: nextKind,
        dungeonId: targetDungeon?.dungeonId ?? '',
        nodeId: targetDungeon?.nodeId ?? '',
        difficulty: Math.max(0, Math.min(MAX_DUNGEON_DIFFICULTY, value.difficulty ?? 0)),
        dungeonRepeatCount: value.dungeonRepeatCount || -1,
      })
      return
    }
    onChange({
      ...value,
      activityKind: nextKind,
      dungeonId: '',
      difficulty: Math.max(0, Math.min(5, value.difficulty ?? 0)),
    })
  }

  return (
    <div className="party-fields">
      <div className="party-field">
        <span>{t('social.field.activity')}</span>
        <DropdownSelect
          label={t('social.field.activity')}
          onSelect={id => handleActivityChange(id as PartyActivityKindType)}
          options={ACTIVITY_OPTIONS.filter(kind => {
            if (kind === value.activityKind) return true
            if (kind === PartyActivityKind.Dungeon) return level >= unlock.dungeon
            if (kind === PartyActivityKind.Enhancement) return level >= unlock.enhancement
            if (kind === PartyActivityKind.Talisman || kind === PartyActivityKind.Formation) return level >= unlock.consumables
            return true
          }).map(kind => ({ id: kind, label: t(`social.activity.${kind}`) }))}
          value={value.activityKind}
        />
      </div>
      {isDungeon ? (
        <>
          <div className="party-field">
            <span>{t('social.field.dungeon')}</span>
            <DropdownSelect
              label={t('social.field.dungeon')}
              onSelect={id => {
                const dg = dungeons.find(d => d.dungeonId === id)
                onChange({ ...value, dungeonId: id, nodeId: dg?.nodeId ?? '' })
              }}
              options={dungeonOptions}
              value={value.dungeonId}
            />
          </div>
          {!isFilterMode && (
            <>
              <div className="party-field">
                <span>{t('combat.dungeon.modeSelectLabel')}</span>
                <DropdownSelect
                  label={t('combat.dungeon.modeSelectLabel')}
                  onSelect={id => onChange({ ...value, difficulty: getDefaultDifficultyForMode(id as DungeonMode) })}
                  options={dungeonModeOptions}
                  value={currentDungeonMode}
                />
              </div>
              <div className="party-field">
                <span>{t('social.field.difficulty')}</span>
                <DropdownSelect
                  label={t('social.field.difficulty')}
                  onSelect={id => onChange({ ...value, difficulty: Number(id) })}
                  options={dungeonDifficultyOptions}
                  value={String(value.difficulty ?? 0)}
                />
              </div>
              <div className="party-field">
                <span>{t('social.field.dungeonRepeat')}</span>
                <DropdownSelect
                  label={t('social.field.dungeonRepeat')}
                  onSelect={id => onChange({ ...value, dungeonRepeatCount: Number(id) })}
                  options={dungeonRepeatOptions}
                  value={String(value.dungeonRepeatCount ?? -1)}
                />
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="party-field">
            <span>{t('social.field.region')}</span>
            <DropdownSelect
              label={t('social.field.region')}
              onSelect={id => {
                // 同区域重选不动当前地点；跨区域切换落到该区域首节点（不限 → nodeId 空串）。
                if (id === regionId) return
                onChange({ ...value, nodeId: perceivedMaps.find(map => map.mapId === id)?.nodes[0]?.nodeId ?? '' })
              }}
              options={regionOptions}
              value={regionId}
            />
          </div>
          <div className="party-field">
            <span>{t('social.field.node')}</span>
            <DropdownSelect
              label={t('social.field.node')}
              onSelect={id => onChange({ ...value, nodeId: id })}
              options={nodeOptions}
              value={value.nodeId}
            />
          </div>
        </>
      )}
      {value.activityKind === PartyActivityKind.Combat && (level >= unlock.duel || (value.difficulty ?? 0) > 0) && (
        <div className="party-field">
          <span>{t('social.field.difficulty')}</span>
          <DropdownSelect
            label={t('social.field.difficulty')}
            onSelect={id => onChange({ ...value, difficulty: Number(id) })}
            options={[
              { id: '0', label: t('app.action.difficultyDefault') },
              { id: '1', label: 'T1' },
              { id: '2', label: 'T2' },
              { id: '3', label: 'T3' },
              { id: '4', label: 'T4' },
              { id: '5', label: 'T5' },
            ]}
            value={String(value.difficulty ?? 0)}
          />
        </div>
      )}
      <label className="party-field">
        <span>{t('social.field.minValuation')}</span>
        <input
          min={0}
          onChange={event => onChange({ ...value, minValuation: event.target.value })}
          placeholder={t('social.field.minValuationPlaceholder')}
          type="number"
          value={value.minValuation}
        />
      </label>
      {showPublic && (
        <label className="party-field party-field--check">
          <input
            checked={value.isPublic}
            onChange={event => onChange({ ...value, isPublic: event.target.checked })}
            type="checkbox"
          />
          <span>{t('social.field.isPublic')}</span>
        </label>
      )}
    </div>
  )
})

/** 开启槽位下拉固定选项集（2~5，§21.13.5）；低于当前队员数的档位由调用方禁用。 */
const SLOT_OPTIONS: readonly number[] = Array.from(
  { length: PARTY_OPEN_SLOTS_MAX - PARTY_OPEN_SLOTS_MIN + 1 },
  (_, index) => PARTY_OPEN_SLOTS_MIN + index,
)

/** 待处理队伍邀请横幅（无队伍时置顶显示）。 */
const PartyInvitationBanner = memo(function PartyInvitationBanner(): React.JSX.Element | null {
  const t = useT()
  const invitation = useSocialStore(state => state.partyInvitation)
  if (!invitation) return null
  return (
    <div className="party-invitation" role="status">
      <span>{t('social.invitation.body', { name: invitation.inviterName, party: invitation.partyName || t('social.invitation.unnamed') })}</span>
      <span className="chat-entry-actions">
        <button onClick={() => gameClient.sendSocialAction('party.accept')} type="button">{t('social.action.accept')}</button>
        <button onClick={() => gameClient.sendSocialAction('party.decline')} type="button">{t('social.action.decline')}</button>
      </span>
    </div>
  )
})

/** 队伍匹配卡片：登记散人条件；已登记时展示当前条件与撤下入口。 */
const MatchSection = memo(function MatchSection({ nodeNames }: { nodeNames: ReadonlyMap<string, string> }): React.JSX.Element {
  const t = useT()
  const seeking = useSocialStore(state => state.seeking)
  const [form, setForm] = useState({ ...DEFAULT_PROFILE_FORM, nodeId: '' })
  const nodeField = useCurrentNodeField(form, setForm)

  const submit = (): void => {
    const party: PartyProfileDto = {
      activityKind: form.activityKind,
      nodeId: nodeField.nodeId,
      minValuation: parseMinValuation(form.minValuation),
      ...(form.activityKind === PartyActivityKind.Dungeon ? { dungeonId: form.dungeonId || null, difficulty: form.difficulty, dungeonRepeatCount: form.dungeonRepeatCount } : {}),
    }
    gameClient.sendSocialAction('party.match.set', undefined, undefined, { party })
  }

  return (
    <section className="party-card">
      <h3>{t('social.match.heading')}</h3>
      <p className="party-card-desc">{t('social.match.desc')}</p>
      {seeking ? (
        <div className="party-seeking">
          <span className="badge">{t('social.match.seeking')}</span>
          <span>{t(`social.activity.${seeking.activityKind}`)} · {nodeLabel(seeking.nodeId, nodeNames, t('social.field.anyNode'), t)}</span>
          {seeking.minValuation > 0 && <span>{t('social.minValuationValue', { value: formatValuation(seeking.minValuation) })}</span>}
          <button onClick={() => gameClient.sendSocialAction('party.match.clear')} type="button">{t('social.action.matchClear')}</button>
        </div>
      ) : (
        <>
          <PartyProfileFields onChange={nodeField.onChange} value={{ ...form, nodeId: nodeField.nodeId }} />
          <div className="party-card-actions">
            <button className="confirm-primary" onClick={submit} type="button">{t('social.action.matchSet')}</button>
          </div>
        </>
      )}
    </section>
  )
})

/** 组队大厅卡片：筛选请求 PartyLobby，渲染公开队伍与匹配中散人。 */
const LobbySection = memo(function LobbySection({ nodeNames }: { nodeNames: ReadonlyMap<string, string> }): React.JSX.Element {
  const t = useT()
  const lobby = useSocialStore(state => state.lobby)
  const myValuation = useSocialStore(state => state.myValuation)
  const myValuationBreakdown = useSocialStore(state => state.myValuationBreakdown)
  const myPartyId = useSocialStore(state => state.party?.partyId ?? null)
  const myPlayerId = useGameStore(state => state.playerId)
  const connection = useGameStore(state => state.connection)
  const dungeons = useGameStore(state => state.dungeons)
  const isLeader = useSocialStore(state => {
    const party = state.party
    return party !== null && party.leaderId === myPlayerId
  })
  // 大厅是浏览工具：筛选默认「不限」全量展示，与创建/匹配表单的「战斗+当前地点」默认区分。
  const [filter, setFilter] = useState<PartyProfileFormState>({
    activityKind: PartyActivityKind.Any as PartyActivityKindType,
    nodeId: '',
    minValuation: '',
    isPublic: true,
    difficulty: 0,
    dungeonId: '',
    dungeonRepeatCount: -1,
  })

  const filterRef = useRef(filter)
  filterRef.current = filter

  const refresh = useCallback((): void => {
    const current = filterRef.current
    gameClient.requestPartyLobby({
      activityKind: current.activityKind === PartyActivityKind.Any ? null : current.activityKind,
      nodeId: current.nodeId || null,
      minValuation: parseMinValuation(current.minValuation) || null,
    })
  }, [])

  // 进入大厅分区且连接在线并完成玩家身份同步后自动拉取一次当前视图；断线重连或切号后自动重刷。
  useEffect(() => {
    if (!myPlayerId || connection !== 'online') return
    refresh()
  }, [connection, myPlayerId, refresh])

  return (
    <section className="party-card">
      <h3>{t('social.lobby.heading')}</h3>
      <p className="party-card-desc">{t('social.lobby.desc')}</p>
      <PartyProfileFields isFilterMode onChange={setFilter} value={filter} />
      <div className="party-card-actions">
        <button className="confirm-primary" onClick={refresh} type="button">{t('social.action.refreshLobby')}</button>
        {myValuation !== null && (
          <ValuationHoverTarget breakdown={myValuationBreakdown} valuation={myValuation}>
            <span className="party-my-valuation" style={{ cursor: 'help' }}>{t('social.lobby.myValuation', { value: formatValuation(myValuation) })}</span>
          </ValuationHoverTarget>
        )}
      </div>

      <h4 className="party-list-heading">{t('social.lobby.partiesHeading')}</h4>
      <ul className="party-lobby-list">
        {(lobby?.parties ?? []).map(entry => {
          const meets = myValuation === null || entry.minValuation <= myValuation
          const isMine = entry.partyId === myPartyId
          return (
            <li className="party-lobby-entry" key={entry.partyId}>
              <div className="party-lobby-entry-head">
                <strong>{entry.name}</strong>
                <span className="badge">{t(`social.activity.${entry.activityKind}`)}</span>
                {entry.activityKind === PartyActivityKind.Dungeon && entry.dungeonId && (() => {
                  const dg = dungeons.find(d => d.dungeonId === entry.dungeonId)
                  const diffMeta = getDungeonDifficultyMeta(entry.difficulty ?? 0)
                  return (
                    <>
                      <span className="party-lobby-node">{resolveLocalizedEntityName(t, 'dungeon', entry.dungeonId, dg?.name)}</span>
                      <span className={`dungeon-diff-pill dungeon-diff-tone--${diffMeta.styleTone}`}>
                        {t('social.dungeon.lobbyDiffCost', {
                          difficulty: t('combat.dungeon.fullDifficultyLabel', {
                            mode: t(`combat.dungeon.mode.${diffMeta.mode}`),
                            tier: t(`combat.dungeon.difficulty.${diffMeta.key}`),
                          }),
                          cost: diffMeta.energyCost,
                        })}
                      </span>
                    </>
                  )
                })()}
                <span className="party-lobby-node">{nodeLabel(entry.nodeId, nodeNames, t('social.field.anyNode'), t)}</span>
                <span className="party-lobby-count">
                  {entry.openSlots != null
                    ? t('social.memberCountOf', { count: occupiedPartySeats(entry.members), slots: entry.openSlots })
                    : t('social.memberCount', { count: occupiedPartySeats(entry.members) })}
                </span>
              </div>
              <div className="party-lobby-entry-meta">
                <span>{t('social.lobby.leader', { name: entry.leaderName })}</span>
                {entry.minValuation > 0 && (
                  <span className={meets ? 'party-gate party-gate--met' : 'party-gate party-gate--unmet'}>
                    {t('social.minValuationValue', { value: formatValuation(entry.minValuation) })}
                  </span>
                )}
              </div>
              <div className="party-lobby-entry-actions">
                {isMine && <span className="badge">{t('social.lobby.myParty')}</span>}
                <button
                  className="party-lobby-share-btn"
                  onClick={() => {
                    const markup = buildPartyChatMarkup({
                      partyId: entry.partyId,
                      name: entry.name,
                      activityKind: entry.activityKind,
                      nodeId: entry.nodeId,
                      minValuation: entry.minValuation,
                      memberCount: occupiedPartySeats(entry.members),
                      maxSlots: entry.openSlots ?? 3,
                    })
                    shareToChat(markup)
                  }}
                  title={t('combat.chat.shareToChat')}
                  type="button"
                >
                  <Icon name="chat" size={13} /> {t('combat.chat.shareToChat')}
                </button>
                {!isMine && myPartyId === null && (
                  <button disabled={!meets || occupiedPartySeats(entry.members) >= (entry.openSlots ?? PARTY_OPEN_SLOTS_DEFAULT)} onClick={() => gameClient.sendSocialAction('party.join', undefined, undefined, { partyId: entry.partyId })} type="button">
                    {meets ? t('social.action.join') : t('social.action.joinLocked')}
                  </button>
                )}
              </div>
            </li>
          )
        })}
        {(lobby?.parties ?? []).length === 0 && <li className="party-lobby-empty">{t('social.lobby.noParties')}</li>}
      </ul>

      <h4 className="party-list-heading">{t('social.lobby.seekersHeading')}</h4>
      <ul className="party-lobby-list">
        {(lobby?.seekers ?? []).map(seeker => (
          <li className="party-lobby-entry" key={seeker.playerId}>
            <div className="party-lobby-entry-head">
              <strong>{seeker.displayName}</strong>
              <PresenceBadge
                offlineIdleDeadlineUnixMilliseconds={seeker.offlineIdleDeadlineUnixMilliseconds}
                online={seeker.online}
                presenceStatus={seeker.presenceStatus}
              />
              <span className="badge">{t(`social.activity.${seeker.activityKind}`)}</span>
              <span className="party-lobby-node">{nodeLabel(seeker.nodeId, nodeNames, t('social.field.anyNode'), t)}</span>
            </div>
            <div className="party-lobby-entry-meta">
              <ValuationHoverTarget breakdown={seeker.valuationBreakdown} valuation={seeker.valuation}>
                <span style={{ cursor: 'help' }}>{t('social.valuationValue', { value: formatValuation(seeker.valuation) })}</span>
              </ValuationHoverTarget>
              {seeker.minValuation > 0 && <span>{t('social.lobby.seekerWants', { value: formatValuation(seeker.minValuation) })}</span>}
            </div>
            {isLeader && seeker.playerId !== myPlayerId && (
              <div className="party-lobby-entry-actions">
                <button onClick={() => gameClient.sendSocialAction('party.invite', seeker.playerId)} type="button">{t('social.action.invite')}</button>
              </div>
            )}
          </li>
        ))}
        {(lobby?.seekers ?? []).length === 0 && <li className="party-lobby-empty">{t('social.lobby.noSeekers')}</li>}
      </ul>
    </section>
  )
})

/** 创建队伍卡片：名称 + 人数上限 + 目标三件套 + 公开开关，提交 party.create。 */
const CreateSection = memo(function CreateSection(): React.JSX.Element {
  const t = useT()
  const [name, setName] = useState('')
  const [openSlots, setOpenSlots] = useState<number>(PARTY_OPEN_SLOTS_DEFAULT)
  const [form, setForm] = useState({ ...DEFAULT_PROFILE_FORM, nodeId: '' })
  const nodeField = useCurrentNodeField(form, setForm)

  const submit = (): void => {
    const isDungeon = form.activityKind === PartyActivityKind.Dungeon
    const party: PartyProfileDto = {
      name: name.trim() || null,
      activityKind: form.activityKind,
      nodeId: nodeField.nodeId,
      minValuation: parseMinValuation(form.minValuation),
      isPublic: form.isPublic,
      difficulty: form.difficulty ?? 0,
      openSlots,
      ...(isDungeon ? { dungeonId: form.dungeonId || null, dungeonRepeatCount: form.dungeonRepeatCount } : {}),
    }
    gameClient.sendSocialAction('party.create', undefined, undefined, { party })
  }

  return (
    <section className="party-card">
      <h3>{t('social.create.heading')}</h3>
      <p className="party-card-desc">{t('social.create.desc')}</p>
      <div className="party-fields">
        <label className="party-field">
          <span>{t('social.field.name')}</span>
          <input
            maxLength={32}
            onChange={event => setName(event.target.value)}
            placeholder={t('social.field.namePlaceholder')}
            value={name}
          />
        </label>
        <div className="party-field">
          <span>{t('social.field.openSlots')}</span>
          <DropdownSelect
            label={t('social.field.openSlots')}
            onSelect={id => setOpenSlots(Number(id))}
            options={SLOT_OPTIONS.map(n => ({ id: String(n), label: `${n}` }))}
            value={String(openSlots)}
          />
        </div>
      </div>
      <PartyProfileFields onChange={nodeField.onChange} showPublic value={{ ...form, nodeId: nodeField.nodeId }} />
      <div className="party-card-actions">
        <button className="confirm-primary" onClick={submit} type="button">{t('social.action.create')}</button>
      </div>
    </section>
  )
})

/** 无队伍态三入口页签（§21.4「自主选择」：任选其一，一次只显示一个模式面板）。 */
const PARTYLESS_TABS: ReadonlyArray<{ id: 'lobby' | 'match' | 'create'; labelKey: string }> = [
  { id: 'lobby', labelKey: 'social.tab.lobby' },
  { id: 'match', labelKey: 'social.tab.match' },
  { id: 'create', labelKey: 'social.tab.create' },
]

/** 无队伍视图：邀请横幅置顶 + 模式页签，按所选模式渲染单一面板。 */
const PartylessView = memo(function PartylessView({ nodeNames }: { nodeNames: ReadonlyMap<string, string> }): React.JSX.Element {
  const t = useT()
  const partySubTab = useUiStore(state => state.partySubTab)
  const setPartySubTab = useUiStore(state => state.setPartySubTab)
  // 'overview' 是在队态页签；离队后回落到默认入口「组队大厅」。
  const entryTab = partySubTab === 'match' || partySubTab === 'create' ? partySubTab : 'lobby'
  return (
    <>
      <PartyInvitationBanner />
      <nav aria-label={t('social.tab.aria')} className="market-tabs party-mode-tabs" role="tablist">
        {PARTYLESS_TABS.map(tab => (
          <button
            aria-selected={entryTab === tab.id}
            className={entryTab === tab.id ? 'active' : ''}
            key={tab.id}
            onClick={() => setPartySubTab(tab.id)}
            role="tab"
            type="button"
          >{t(tab.labelKey)}</button>
        ))}
      </nav>
      {entryTab === 'lobby' && <LobbySection nodeNames={nodeNames} />}
      {entryTab === 'match' && <MatchSection nodeNames={nodeNames} />}
      {entryTab === 'create' && <CreateSection />}
    </>
  )
})

/**
 * 队长档案编辑弹窗 (LeaderProfileModal)：改名 + 三件套 + 公开开关 + 开启槽位。
 * 仅由「修改队伍」按钮挂载（关闭即卸载），每次打开从 party 快照重新初始化表单；
 * 槽位走独立 party.slots 指令即选即调，档案字段经 party.update 一次性提交后关闭。
 */
const LeaderProfileModal = memo(function LeaderProfileModal({ onClose }: {
  onClose: () => void
}): React.JSX.Element | null {
  const t = useT()
  const party = useSocialStore(state => state.party)
  const setPartySlots = useSocialStore(state => state.setPartySlots)
  const [name, setName] = useState(party?.name ?? '')
  const [form, setForm] = useState<PartyProfileFormState>({
    activityKind: (party?.activityKind ?? PartyActivityKind.Any) as PartyActivityKindType,
    nodeId: party?.nodeId ?? '',
    minValuation: party && party.minValuation > 0 ? String(party.minValuation) : '',
    isPublic: party?.isPublic ?? true,
    difficulty: party?.difficulty ?? 0,
    dungeonId: party?.dungeonId ?? '',
    dungeonRepeatCount: party?.dungeonRepeatCount ?? -1,
  })
  // 会话进行中调整槽位需二次确认（§21.13：阵容锁定，变动即散场）
  const [pendingSlots, setPendingSlots] = useState<number | null>(null)
  useEffect(() => {
    if (pendingSlots !== null && (!party?.activeSession || pendingSlots < occupiedPartySeats(party.members))) {
      setPendingSlots(null)
    }
  }, [party?.activeSession, party?.members, pendingSlots])
  if (!party) return null

  const submit = (): void => {
    const isDungeon = form.activityKind === PartyActivityKind.Dungeon
    const partyPatch: PartyProfileDto = {
      name: name.trim() || null,
      activityKind: form.activityKind,
      nodeId: form.nodeId,
      minValuation: parseMinValuation(form.minValuation),
      isPublic: form.isPublic,
      difficulty: form.difficulty ?? 0,
      ...(isDungeon ? { dungeonId: form.dungeonId || null, dungeonRepeatCount: form.dungeonRepeatCount } : {}),
    }
    gameClient.sendSocialAction('party.update', undefined, undefined, { party: partyPatch })
    onClose()
  }

  const openSlots = party.openSlots ?? PARTY_OPEN_SLOTS_DEFAULT
  const selectSlots = (id: string): void => {
    const next = Number(id)
    // 低于当前队员数的档位在选项上即禁用；会话中调整先经确认弹窗提示散场。
    if (party.activeSession !== null && party.activeSession !== undefined) setPendingSlots(next)
    else setPartySlots(next)
  }

  return (
    <Modal labelledBy="party-edit-modal-title" onClose={onClose} open size="medium">
      <header className="panel-header modal-form-header">
        <h2 id="party-edit-modal-title">{t('social.manage.heading')}</h2>
      </header>
      <div className="party-fields">
        <label className="party-field">
          <span>{t('social.field.name')}</span>
          <input maxLength={32} onChange={event => setName(event.target.value)} value={name} />
        </label>
        <div className="party-field">
          <span>{t('social.field.openSlots')}</span>
          <DropdownSelect
            label={t('social.field.openSlots')}
            onSelect={selectSlots}
            options={SLOT_OPTIONS.map(n => ({ id: String(n), label: `${n}`, disabled: n < occupiedPartySeats(party.members) }))}
            value={String(openSlots)}
          />
        </div>
      </div>
      <PartyProfileFields onChange={setForm} showPublic value={form} />
      <p className="party-card-desc">{t('social.field.openSlotsHint')}</p>
      <div className="modal-form-actions">
        <button className="modal-form-cancel" onClick={onClose} type="button">{t('common.cancel')}</button>
        <button className="modal-form-submit active" onClick={submit} type="button">{t('social.action.saveProfile')}</button>
      </div>
      <ConfirmDialog
        description={`${t('social.confirm.slotsDesc', { slots: pendingSlots ?? openSlots })}${t('social.confirm.sessionSuffix')}`}
        onClose={() => setPendingSlots(null)}
        onConfirm={() => { if (pendingSlots !== null) setPartySlots(pendingSlots) }}
        open={pendingSlots !== null}
        title={t('social.confirm.slotsTitle')}
      />
    </Modal>
  )
})

/**
 * 本人复活时机策略（总纲 §7.9.4.1）：倒地读条走完后是否立刻起身，由成员本人设定，
 * 因此不受 isLeader 限制——队内人人可改自己那一条，改动只写本人 settings（respawn.policy 命令）。
 * 三选一用 OptionToggle；「指定队友存活」联动展开队友下拉（排除自己）。
 */
const RespawnPolicyField = memo(function RespawnPolicyField({
  members,
  myPlayerId,
}: {
  members: readonly PartyMemberDto[]
  myPlayerId: string
}): React.JSX.Element {
  const t = useT()
  const policy = useGameStore(state => state.respawnPolicy)
  const targetPlayerId = useGameStore(state => state.respawnTargetPlayerId)
  const setRespawnPolicy = useSocialStore(state => state.setRespawnPolicy)
  const teammates = useMemo(() => members.filter(member => member.playerId !== myPlayerId), [members, myPlayerId])
  // 三项始终呈现：本设置属于玩家自己，不因当前是否组队而隐藏或禁用。
  const options = useMemo<OptionToggleOption<RespawnPolicy>[]>(() => [
    { value: 'immediate', label: t('social.respawn.immediate') },
    { value: 'all-allies-ready', label: t('social.respawn.allAlliesReady') },
    { value: 'target-ally-alive', label: t('social.respawn.targetAllyAlive') },
  ], [t])
  // 观察对象只在队伍内有意义：指向已不在队的玩家时按未指定展示，等玩家重新选择。
  const targetInParty = targetPlayerId !== null && teammates.some(member => member.playerId === targetPlayerId)

  return (
    <div className="party-respawn-row">
      <span className="party-respawn-label">{t('social.respawn.heading')}</span>
      <OptionToggle
        ariaLabel={t('social.respawn.heading')}
        onChange={next => {
          if (next !== 'target-ally-alive') {
            setRespawnPolicy(next)
            return
          }
          // 切到该策略必须同时给出观察对象：沿用仍在队中的旧目标，否则取首位队友。
          // 客户端不替玩家臆断长期选择——队伍归属一变服务端会把策略重置回直接复活。
          const retained = teammates.find(member => member.playerId === targetPlayerId) ?? teammates[0]
          if (retained === undefined) return
          setRespawnPolicy('target-ally-alive', retained.playerId)
        }}
        options={options}
        value={policy}
      />
      {policy === 'target-ally-alive' && teammates.length > 0 && (
        <div className="party-respawn-target">
          <DropdownSelect
            label={t('social.respawn.targetPlaceholder')}
            onSelect={playerId => { setRespawnPolicy('target-ally-alive', playerId) }}
            options={teammates.map(member => ({ id: member.playerId, label: member.displayName }))}
            value={targetInParty ? targetPlayerId ?? '' : ''}
          />
        </div>
      )}
      <span className="party-card-desc">{t('social.respawn.waitNote')}</span>
    </div>
  )
})

/** 在队视图：顶部操作条 + 档案摘要 + 槽位横排成员卡（银河奶牛式）；大厅与创建只在无队伍态出现。 */
const PartyView = memo(function PartyView({ nodeNames }: { nodeNames: ReadonlyMap<string, string> }): React.JSX.Element | null {
  const t = useT()
  const party = useSocialStore(state => state.party)
  const myPlayerId = useGameStore(state => state.playerId)
  const dungeons = useGameStore(state => state.dungeons)
  const nodeDuelCombatTeamCount = useGameStore(state => state.nodeDuelCombatTeamCount)
  const nodeDuelCombatTeamsByBracket = useGameStore(state => state.nodeDuelCombatTeamsByBracket)
  const partyBracket = getDifficultyBracket(party?.difficulty ?? 0)
  const displayedNodeTeams = nodeDuelCombatTeamsByBracket
    ? (nodeDuelCombatTeamsByBracket[partyBracket] ?? 0)
    : nodeDuelCombatTeamCount
  const setPartyDifficulty = (difficulty: number): void => {
    gameClient.sendSocialAction('party.update', undefined, undefined, { party: { difficulty } })
  }
  const setPartyDungeon = (dungeonId: string): void => {
    const dg = dungeons.find(d => d.dungeonId === dungeonId)
    gameClient.sendSocialAction('party.update', undefined, undefined, {
      party: { activityKind: PartyActivityKind.Dungeon, dungeonId, nodeId: dg?.nodeId ?? party?.nodeId ?? '' },
    })
  }
  const setPartyDungeonRepeat = (dungeonRepeatCount: number): void => {
    gameClient.sendSocialAction('party.update', undefined, undefined, { party: { dungeonRepeatCount } })
  }
  const friends = useSocialStore(state => state.friends)
  const shen = useGameStore(s => (s.stats.realmLevel ?? 1) >= 67)
  const unitBusy = useGameStore(s => !!s.world.yuanshen?.queue.entries.length)
  const together = useGameStore(s => !!s.world.nodeId && s.world.nodeId === s.world.yuanshen?.world.nodeId)
  const [bringYuanshen, setBringYuanshen] = useState(false)
  const readyParty = useSocialStore(state => state.readyParty)
  const unreadyParty = useSocialStore(state => state.unreadyParty)
  const level = useGameStore(featureLevel)
  const setPartyPvp = useSocialStore(state => state.setPartyPvp)
  const setPartyAssist = useSocialStore(state => state.setPartyAssist)
  const requestPlayerCard = useSocialStore(state => state.requestPlayerCard)
  const [editing, setEditing] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmDisband, setConfirmDisband] = useState(false)
  const [confirmQuitSession, setConfirmQuitSession] = useState<{ sessionId: string; preparationGeneration: string } | null>(null)
  // 「不限」队伍就绪后同样发起野外讨伐。
  const partyHunt = party?.activityKind === PartyActivityKind.Combat || party?.activityKind === PartyActivityKind.Any
  const loadout = useActionLoadoutGroup('party', partyHunt, party?.pvpEnabled === true)
  const preparationGeneration = party?.members.find(member => member.playerId === myPlayerId)?.preparationGeneration
  const readyPending = useSocialStore(state => Boolean(preparationGeneration && state.readyPendingGeneration === preparationGeneration))
  const [kickTarget, setKickTarget] = useState<{ playerId: string; name: string } | null>(null)
  const prevPartyIdRef = useRef<string | null>(party?.partyId ?? null)
  useEffect(() => {
    const currentPartyId = party?.partyId ?? null
    if (prevPartyIdRef.current !== currentPartyId) {
      prevPartyIdRef.current = currentPartyId
      setBringYuanshen(false)
      setEditing(false)
      setConfirmLeave(false)
      setConfirmDisband(false)
      setConfirmQuitSession(null)
      setKickTarget(null)
      return
    }
    if (!party) return
    const leader = party.leaderId === myPlayerId
    if (!leader) {
      setEditing(false)
      setConfirmDisband(false)
      setKickTarget(null)
    } else if (kickTarget && !party.members.some(m => m.playerId === kickTarget.playerId)) {
      setKickTarget(null)
    }
    if (
      confirmQuitSession &&
      (party.activeSession?.sessionId !== confirmQuitSession.sessionId ||
        preparationGeneration !== confirmQuitSession.preparationGeneration)
    ) {
      setConfirmQuitSession(null)
    }
  }, [confirmQuitSession, kickTarget, myPlayerId, party, preparationGeneration])
  if (!party) return null

  const isLeader = party.leaderId === myPlayerId
  const isDungeonParty = party.activityKind === PartyActivityKind.Dungeon
  const activeDungeonDef = isDungeonParty && party.dungeonId
    ? dungeons.find(d => d.dungeonId === party.dungeonId)
    : undefined
  const dungeonDifficulty = party.difficulty ?? 0
  const dungeonDiffMeta = isDungeonParty ? getDungeonDifficultyMeta(dungeonDifficulty) : null
  const dungeonEnergyCost = isDungeonParty ? getDungeonEnergyCost(dungeonDifficulty) : 0
  const hasPayingMember = isDungeonParty
    ? party.members.some(m => !m.assistMode && (m.tiliCurrent ?? TILI_MAX) >= dungeonEnergyCost * (m.bringYuanshen ? 2 : 1))
    : true
  const memberIds = new Set(party.members.map(member => member.playerId))
  const invitableFriends = friends.filter(friend => !memberIds.has(friend.playerId))
  // 同图共战（§21.13）：开启槽位即队伍容量；会话进行中阵容冻结，本人参战开关转为「退出斗法」散场确认。
  const openSlots = party.openSlots ?? PARTY_OPEN_SLOTS_DEFAULT
  const sessionActive = party.activeSession !== null && party.activeSession !== undefined
  const occupied = occupiedPartySeats(party.members)
  const canBring = shen && together && !unitBusy && occupied < openSlots
  const readyCount = occupiedPartySeats(party.members.filter(member => member.ready))
  // 会话期间成员变动（离队/移出/收窄槽位）即散场：确认弹窗统一追加散场提示。
  const sessionSuffix = sessionActive ? t('social.confirm.sessionSuffix') : ''
  const selfMember = party.members.find(member => member.playerId === myPlayerId)
  const quitSessionId = confirmQuitSession?.sessionId === party.activeSession?.sessionId
    && confirmQuitSession?.preparationGeneration === preparationGeneration ? confirmQuitSession?.sessionId : undefined
  const toggleSelfReady = (): void => {
    if (party.activeSession && preparationGeneration)
      setConfirmQuitSession({ sessionId: party.activeSession.sessionId, preparationGeneration })
    else if (selfMember?.ready) unreadyParty()
    else readyParty({ ...loadout.payload, bringYuanshen: canBring && bringYuanshen })
  }
  const sortedMembers = [...party.members].sort(
    (a, b) => Number(b.playerId === party.leaderId) - Number(a.playerId === party.leaderId),
  )
  const slotMembers: (PartyMemberDto | null)[] = [...sortedMembers]
  for (let i = occupied; i < openSlots; i++) slotMembers.push(null)

  return (
    <>
      <section className="party-card party-card--header">
        <div className="party-actions">
          <span className="party-actions-group">
            {isLeader && (
              <button onClick={() => setEditing(true)} type="button">{t('social.action.editProfile')}</button>
            )}
            {isDungeonParty && (
              <>
                <label className="party-difficulty-select" title={t('social.field.dungeon')}>
                  <span className="party-difficulty-label">{t('social.field.dungeon')}</span>
                  <select
                    aria-label={t('social.field.dungeon')}
                    className="difficulty-select"
                    disabled={!isLeader}
                    onChange={event => setPartyDungeon(event.target.value)}
                    value={party.dungeonId ?? ''}
                  >
                    {dungeons.map(dg => (
                      <option key={dg.dungeonId} value={dg.dungeonId}>
                        {resolveLocalizedEntityName(t, 'dungeon', dg.dungeonId, dg.name)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="party-difficulty-select" title={t('combat.dungeon.modeSelectLabel')}>
                  <span className="party-difficulty-label">{t('combat.dungeon.modeSelectLabel')}</span>
                  <select
                    aria-label={t('combat.dungeon.modeSelectLabel')}
                    className="difficulty-select"
                    disabled={!isLeader}
                    onChange={event => setPartyDifficulty(getDefaultDifficultyForMode(event.target.value as DungeonMode))}
                    value={getDungeonMode(dungeonDifficulty)}
                  >
                    <option value="virtual">{t('combat.dungeon.mode.virtual')}</option>
                    <option value="reality">{t('combat.dungeon.mode.reality')}</option>
                  </select>
                </label>
                <label className="party-difficulty-select" title={t('social.field.difficulty')}>
                  <span className="party-difficulty-label">{t('social.field.difficulty')}</span>
                  <select
                    aria-label={t('social.field.difficulty')}
                    className="difficulty-select"
                    disabled={!isLeader}
                    onChange={event => setPartyDifficulty(Number(event.target.value))}
                    value={dungeonDifficulty}
                  >
                    {getDungeonDifficultiesByMode(getDungeonMode(dungeonDifficulty)).map(meta => (
                      <option key={meta.level} value={meta.level}>
                        {t('social.dungeon.lobbyDiffCost', {
                          difficulty: t(`combat.dungeon.difficulty.${meta.key}`),
                          cost: meta.energyCost,
                        })}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="party-difficulty-select" title={t('social.field.dungeonRepeat')}>
                  <span className="party-difficulty-label">{t('social.field.dungeonRepeat')}</span>
                  <select
                    aria-label={t('social.field.dungeonRepeat')}
                    className="difficulty-select"
                    disabled={!isLeader}
                    onChange={event => setPartyDungeonRepeat(Number(event.target.value))}
                    value={party.dungeonRepeatCount ?? -1}
                  >
                    {DUNGEON_REPEAT_OPTIONS.map(n => (
                      <option key={n} value={n}>
                        {n === -1 ? t('social.field.dungeonRepeatInfinite') : t('social.field.dungeonRepeatCount', { count: n })}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {party.activityKind === 'combat' && (level >= unlock.duel || party.pvpEnabled || (party.difficulty ?? 0) > 0) && (
              <>
                <label className="party-difficulty-select" title={t('social.field.difficulty')}>
                  <span className="party-difficulty-label">{t('social.field.difficulty')}</span>
                  <select
                    aria-label={t('social.field.difficulty')}
                    className="difficulty-select"
                    disabled={!isLeader}
                    onChange={event => setPartyDifficulty(Number(event.target.value))}
                    value={party.difficulty ?? 0}
                  >
                    <option value={0}>{t('app.action.difficultyDefault')}</option>
                    <option value={1}>T1</option>
                    <option value={2}>T2</option>
                    <option value={3}>T3</option>
                    <option value={4}>T4</option>
                    <option value={5}>T5</option>
                  </select>
                </label>
                <label className="party-pvp-toggle" title={t('social.pvp.hint')}>
                  <input
                    checked={party.pvpEnabled}
                    disabled={!isLeader}
                    onChange={event => setPartyPvp(event.target.checked)}
                    type="checkbox"
                  />
                  <span>{t('social.pvp.label')}</span>
                  {displayedNodeTeams !== null && (
                    <span className="party-pvp-teams-badge">
                      {t('app.action.duel.nodeTeams', { count: displayedNodeTeams })}
                    </span>
                  )}
                </label>
              </>
            )}
          </span>
          <span className="party-actions-group">
            <button
              className="party-share-btn"
              onClick={() => {
                const markup = buildPartyChatMarkup({
                  partyId: party.partyId,
                  name: party.name,
                  activityKind: party.activityKind,
                  nodeId: party.nodeId,
                  minValuation: party.minValuation,
                  memberCount: occupied,
                  maxSlots: openSlots,
                })
                shareToChat(markup)
              }}
              title={t('combat.chat.shareToChat')}
              type="button"
            >
              <Icon name="chat" size={13} /> {t('combat.chat.shareToChat')}
            </button>
            <button onClick={() => setConfirmLeave(true)} type="button">{t('social.action.leave')}</button>
            {isLeader && (
              <button className="danger" onClick={() => setConfirmDisband(true)} type="button">{t('social.action.disband')}</button>
            )}
          </span>
        </div>
        <h3 className="party-name">{party.name}</h3>
        <p className="party-meta">
          {t(`social.activity.${party.activityKind}`)}
          {party.activityKind === 'combat' && ` (${(party.difficulty ?? 0) > 0 ? `T${party.difficulty}` : t('app.action.difficultyDefault')})`}
          {isDungeonParty && activeDungeonDef && ` · ${resolveLocalizedEntityName(t, 'dungeon', activeDungeonDef.dungeonId, activeDungeonDef.name)}`}
          {isDungeonParty && dungeonDiffMeta && ` (${t('combat.dungeon.fullDifficultyLabel', { mode: t(`combat.dungeon.mode.${dungeonDiffMeta.mode}`), tier: t(`combat.dungeon.difficulty.${dungeonDiffMeta.key}`) })} · ${t('social.dungeon.costPerRun', { cost: dungeonEnergyCost })})`}
          {isDungeonParty && ` · ${(party.dungeonRepeatCount ?? -1) < 0 ? t('social.dungeon.metaRepeatInfinite') : t('social.dungeon.metaRepeatCount', { count: party.dungeonRepeatCount ?? 1 })}`}
          {' · '}{nodeLabel(party.nodeId, nodeNames, t('social.field.anyNode'), t)}
          {' · '}{party.isPublic ? t('social.visibility.public') : t('social.visibility.private')}
          {party.minValuation > 0 && ` · ${t('social.minValuationValue', { value: formatValuation(party.minValuation) })}`}
          {' · '}{t('social.memberCountOf', { count: occupied, slots: openSlots })}
        </p>
        {isDungeonParty && <p className="party-card-desc">{t('social.dungeon.noPvpNote')}</p>}
        {/* 复活时机策略属本人设置：队内人人可改自己那条，不受队长权限限制。 */}
        <RespawnPolicyField members={party.members} myPlayerId={myPlayerId} />
      </section>

      <section className="party-card">
        <div className="party-ready-row">
          <span className="badge">{t('social.ready.count', { ready: readyCount, count: occupied })}</span>
          <span className="party-card-desc">{t('social.ready.hint')}</span>
          {shen && !sessionActive && !selfMember?.ready && <label>
            <input type="checkbox" disabled={!canBring || readyPending} checked={canBring && bringYuanshen}
              onChange={e => setBringYuanshen(e.target.checked)} />
            {t('insight.unit.party')}{!canBring && ` · ${t(unitBusy ? 'insight.unit.busy' : together ? 'insight.unit.full' : 'insight.unit.away')}`}
          </label>}
          {!sessionActive && !selfMember?.ready && showActionLoadout(level, loadout) && <ActionLoadoutGroup loadout={loadout}
            disabled={readyPending || !preparationGeneration} />}
        </div>
        {isDungeonParty && !hasPayingMember && (
          <p className="party-dungeon-warn" role="alert">{t('social.dungeon.allAssistWarn')}</p>
        )}
        <ul className="party-slot-grid">
          {slotMembers.map((member, index) => member === null ? (
            <li className="party-slot" key={`empty-${index}`}>
              <div className="party-slot-empty">{t('social.members.emptySlot')}</div>
            </li>
          ) : (
            <li className={`party-slot${member.playerId === myPlayerId ? ' is-self' : ''}`} key={member.playerId}>
              {/* 整卡可点击打开角色信息卡（§21.14）；内部移出 × 与就绪勾选均阻断冒泡。 */}
              <div
                aria-label={t('social.card.viewAria', { name: member.displayName })}
                className="party-slot-card is-viewable"
                onClick={() => requestPlayerCard(member.playerId)}
                onKeyDown={event => {
                  if (event.target !== event.currentTarget || isImeComposingKeyEvent(event.nativeEvent)) return
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  requestPlayerCard(member.playerId)
                }}
                role="button"
                tabIndex={0}
              >
                <div className="party-slot-head">
                  <strong className="chat-entry-name">
                    {member.displayName}
                    {member.bringYuanshen && <em className="chat-leader-mark">+{t('insight.unit.shen')}</em>}
                    {member.playerId === party.leaderId && <em className="chat-leader-mark">{t('social.members.leader')}</em>}
                  </strong>
                  <PresenceBadge
                    offlineIdleDeadlineUnixMilliseconds={member.offlineIdleDeadlineUnixMilliseconds}
                    online={member.online}
                    presenceStatus={member.presenceStatus}
                  />
                </div>
                {member.levelMalus !== undefined && member.levelMalus > 0 && (
                  <FloatingTooltip
                    placement="top"
                    title={t('social.members.malusTooltip', { percent: Math.round(member.levelMalus * 100) })}
                    tone="danger"
                  >
                    <span className="party-malus-badge" onClick={event => event.stopPropagation()}>
                      {t('social.members.malusBadge', { percent: Math.round(member.levelMalus * 100) })}
                    </span>
                  </FloatingTooltip>
                )}
                {isLeader && member.playerId !== myPlayerId && (
                  <button
                    aria-label={t('social.action.kick')}
                    className="party-slot-kick"
                    onClick={event => {
                      event.stopPropagation()
                      setKickTarget({ playerId: member.playerId, name: member.displayName })
                    }}
                    title={t('social.action.kick')}
                    type="button"
                  >×</button>
                )}
                <div className="party-slot-avatar" aria-hidden="true">
                  <CharacterAvatar actorId={resolvePlayerActorId(member.avatar)} name={member.displayName} role="player" />
                </div>
                <div className="party-slot-meta">
                  <ValuationHoverTarget breakdown={member.valuationBreakdown} valuation={member.valuation}>
                    <span className="party-member-valuation" style={{ cursor: 'help' }}>{t('social.valuationValue', { value: formatValuation(member.valuation) })}</span>
                  </ValuationHoverTarget>
                  {isDungeonParty && (
                    <div className="party-dungeon-tili-row" onClick={event => event.stopPropagation()}>
                      {(() => {
                        const memberTili = member.tiliCurrent ?? 0
                        const memberMax = member.tiliMax ?? TILI_MAX
                        const tiliShort = memberTili < dungeonEnergyCost
                        return (
                          <>
                            <span className={`party-tili-badge${tiliShort ? ' is-short' : ''}`}>
                              <Icon name="bolt" size={11} />
                              {t('social.dungeon.tiliBadge', { current: memberTili, max: memberMax })}
                            </span>
                            {member.assistMode ? (
                              <span className="party-assist-badge">{t('social.dungeon.assistBadge')}</span>
                            ) : tiliShort ? (
                              <span className="party-assist-badge">{t('social.dungeon.tiliShortBadge')}</span>
                            ) : null}
                          </>
                        )
                      })()}
                    </div>
                  )}
                </div>
                {/* 就绪勾选与秘境助战勾选是卡内独立控件：拦截冒泡避免误触角色卡。 */}
                <div className="party-slot-foot" onClick={event => event.stopPropagation()}>
                  {member.playerId === myPlayerId ? (
                    <>
                      <label className="party-slot-ready">
                        <input checked={member.ready} disabled={!preparationGeneration || readyPending} onChange={toggleSelfReady} type="checkbox" />
                        <span>{t('social.ready.status')}</span>
                      </label>
                      {isDungeonParty && (
                        <FloatingTooltip placement="top" title={t('social.dungeon.assistToggleHint')} tone="qi">
                          <label className="party-slot-assist">
                            <input
                              checked={Boolean(member.assistMode)}
                              onChange={event => setPartyAssist(event.target.checked)}
                              type="checkbox"
                            />
                            <span>{t('social.dungeon.assistToggleLabel')}</span>
                          </label>
                        </FloatingTooltip>
                      )}
                    </>
                  ) : (
                    <span className={`party-ready-tag${member.ready ? ' is-ready' : ''}`}>
                      {member.ready ? t('social.ready.status') : t('social.ready.notReady')}
                    </span>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {isLeader && invitableFriends.length > 0 && (
          <div className="party-invite-row">
            <span>{t('social.members.inviteFriend')}</span>
            {invitableFriends.map(friend => (
              <button key={friend.playerId} onClick={() => gameClient.sendSocialAction('party.invite', friend.playerId)} type="button">
                {friend.displayName}
              </button>
            ))}
          </div>
        )}
      </section>

      {editing && isLeader && <LeaderProfileModal onClose={() => setEditing(false)} />}


      <ConfirmDialog
        description={(isLeader ? t('social.confirm.leaveLeaderDesc') : t('social.confirm.leaveDesc')) + sessionSuffix}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => gameClient.sendSocialAction('party.leave')}
        open={confirmLeave}
        title={t('social.confirm.leaveTitle')}
      />
      <ConfirmDialog
        danger
        description={t('social.confirm.quitSessionDesc')}
        onClose={() => setConfirmQuitSession(null)}
        onConfirm={() => { if (quitSessionId) unreadyParty(quitSessionId) }}
        open={Boolean(quitSessionId)}
        title={t('social.confirm.quitSessionTitle')}
      />
      <ConfirmDialog
        danger
        description={t('social.confirm.disbandDesc') + sessionSuffix}
        onClose={() => setConfirmDisband(false)}
        onConfirm={() => gameClient.sendSocialAction('party.disband')}
        open={confirmDisband && isLeader}
        title={t('social.confirm.disbandTitle')}
      />
      <ConfirmDialog
        danger
        description={t('social.confirm.kickDesc', { name: kickTarget?.name ?? '' }) + sessionSuffix}
        onClose={() => setKickTarget(null)}
        onConfirm={() => { if (isLeader && kickTarget && memberIds.has(kickTarget.playerId)) gameClient.sendSocialAction('party.kick', kickTarget.playerId) }}
        open={isLeader && kickTarget !== null && memberIds.has(kickTarget.playerId)}
        title={t('social.confirm.kickTitle')}
      />
    </>
  )
})

/** GET /api/v1/doudizhu/queues 轮询响应形态。 */
interface DouDiZhuQueuesResponseDto {
  matchingTier?: number | null
  queueCounts?: number[] | null
}

/**
 * 对弈八阶品级下拉框 (DouDiZhuTierSelect)：
 * 基于 FloatingPopover Portal 弹出八阶选项（凡~帝八品品质色、底注与实时排队人数），
 * 替代平铺占屏的 8 卡片网格。
 */
const DouDiZhuTierSelect = memo(function DouDiZhuTierSelect({
  selectedTier,
  matchingTier,
  queueCounts,
  mySpiritStones,
  onSelect,
}: {
  selectedTier: number
  matchingTier: number | null
  queueCounts: readonly number[]
  mySpiritStones: number
  onSelect: (tier: number) => void
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [triggerWidth, setTriggerWidth] = useState(0)
  const [placement, setPlacement] = useState<FloatingPlacement>('bottom-start')
  const rootRef = useRef<HTMLDivElement>(null)

  const selectedMeta = getDouDiZhuTierMeta(selectedTier)
  const selectedCount = queueCounts[selectedMeta.tier - 1] ?? 0
  const isMatchingSelected = matchingTier === selectedMeta.tier

  return (
    <div
      className={`party-select ddz-tier-select ddz-tier--q${selectedMeta.tier}${open ? ' is-open' : ''}${isMatchingSelected ? ' is-matching' : ''}`}
      ref={rootRef}
    >
      <FloatingPopover
        className="party-select-popover-card ddz-tier-popover-card"
        content={({ close }) => (
          <div
            aria-label={t('social.doudizhu.tierAria')}
            className="party-select-options ddz-tier-options"
            role="listbox"
            style={triggerWidth > 0 ? { minWidth: Math.max(triggerWidth, 236) } : { minWidth: 236 }}
          >
            {DOUDIZHU_TIERS.map(meta => {
              const count = queueCounts[meta.tier - 1] ?? 0
              const isSelected = selectedTier === meta.tier
              const isMatching = matchingTier === meta.tier
              const locked = mySpiritStones < meta.requiredStones
              return (
                <button
                  aria-selected={isSelected}
                  className={`party-select-option ddz-tier-option ddz-tier--q${meta.tier}${isSelected ? ' is-selected' : ''}${isMatching ? ' is-matching' : ''}${locked ? ' is-locked' : ''}`}
                  key={meta.tier}
                  onClick={() => {
                    onSelect(meta.tier)
                    close()
                  }}
                  role="option"
                  type="button"
                >
                  <strong className="ddz-tier-name">{t(`social.doudizhu.tier.${meta.key}`)}</strong>
                  <span className="ddz-tier-stake">
                    <ItemIcon itemId="currency.spirit-stone" />
                    <UnitNumber disableTooltip value={meta.baseStake} />
                  </span>
                  <span className={`ddz-tier-queue${count > 0 || isMatching ? ' is-hot' : ''}`}>
                    {isMatching
                      ? t('social.doudizhu.matchingBadge', { count: Math.max(1, count) })
                      : t('social.doudizhu.queueCount', { count })}
                  </span>
                </button>
              )
            })}
          </div>
        )}
        gap={3}
        onOpenChange={next => {
          setOpen(next)
          if (next && rootRef.current) setTriggerWidth(Math.ceil(rootRef.current.getBoundingClientRect().width))
        }}
        onPlacementChange={setPlacement}
        open={open}
        placement="bottom-start"
        size="auto"
        trigger="click"
        triggerAs="button"
        triggerClassName="party-select-trigger ddz-tier-select-trigger"
      >
        <span className="ddz-tier-trigger-main">
          <strong className="ddz-tier-name">{t(`social.doudizhu.tier.${selectedMeta.key}`)}</strong>
          <span className="ddz-tier-stake">
            <ItemIcon itemId="currency.spirit-stone" />
            <UnitNumber disableTooltip value={selectedMeta.baseStake} />
          </span>
          <span className={`ddz-tier-queue${selectedCount > 0 || isMatchingSelected ? ' is-hot' : ''}`}>
            {isMatchingSelected
              ? t('social.doudizhu.matchingBadge', { count: Math.max(1, selectedCount) })
              : t('social.doudizhu.queueCount', { count: selectedCount })}
          </span>
        </span>
        <span aria-hidden="true" className="party-select-arrow">{placement.startsWith('top') ? '▴' : '▾'}</span>
      </FloatingPopover>
    </div>
  )
})

/** 同道独立对弈子页：单卡高密度匹配面板（顶栏八阶品级下拉 + 底栏微型指标与匹配操作）；开局后切换为正式牌桌。 */
export const DouDiZhuPage = memo(function DouDiZhuPage(): React.JSX.Element {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const mySpiritStones = useGameStore(state =>
    Math.floor(state.inventory.find(entry => entry.itemId === 'currency.spirit-stone' && !entry.variant)?.amount ?? 0),
  )
  const game = useSocialStore(state => state.douDiZhuGame)
  const matchingTier = useSocialStore(state => state.douDiZhuMatchingTier)
  const queueCounts = useSocialStore(state => state.douDiZhuQueueCounts)
  const applyQueues = useSocialStore(state => state.applyDouDiZhuQueues)
  const joinMatch = useSocialStore(state => state.joinDouDiZhuMatch)
  const cancelMatch = useSocialStore(state => state.cancelDouDiZhuMatch)
  const leaveGame = useSocialStore(state => state.leaveDouDiZhu)
  const bid = useSocialStore(state => state.bidDouDiZhu)
  const play = useSocialStore(state => state.playDouDiZhu)
  const pass = useSocialStore(state => state.passDouDiZhu)
  const setHosted = useSocialStore(state => state.setDouDiZhuHosted)

  const [selectedTier, setSelectedTier] = useState<number>(() => matchingTier ?? 1)
  const [rulesOpen, setRulesOpen] = useState(false)

  const idleModeOpen = useUiStore(state => state.idleModeOpen)

  useEffect(() => {
    if (matchingTier !== null) setSelectedTier(matchingTier)
  }, [matchingTier])

  // 停留在选场界面时每 3 秒轻量轮询八阶排队人数快照（纯内存接口，0 数据库查询）。
  useEffect(() => {
    if (game !== null || idleModeOpen) return undefined
    let cancelled = false
    let inFlight = false
    let activeController: AbortController | null = null
    const pullQueues = (): void => {
      if (inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      const controller = new AbortController()
      activeController = controller
      const sessionGen = getSessionGeneration()
      requestJson<DouDiZhuQueuesResponseDto>('/api/v1/doudizhu/queues', { signal: controller.signal })
        .then(dto => {
          if (!cancelled && !controller.signal.aborted && getSessionGeneration() === sessionGen) applyQueues(dto)
        })
        .catch(() => { /* 忽略瞬时网络抖动，由下次轮询或 WS 状态帧恢复 */ })
        .finally(() => {
          if (activeController === controller) {
            activeController = null
            inFlight = false
          }
        })
    }
    const handleVisibility = (): void => {
      if (document.visibilityState === 'visible') pullQueues()
      else {
        activeController?.abort()
        activeController = null
        inFlight = false
      }
    }
    pullQueues()
    const timer = window.setInterval(pullQueues, 3000)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      cancelled = true
      activeController?.abort()
      activeController = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [game !== null, idleModeOpen, applyQueues])

  const gameRef = useRef(game)
  gameRef.current = game
  const handleBid = useCallback((action: 'call' | 'rob' | 'pass'): boolean => {
    const current = gameRef.current
    return current ? bid(current, action) : false
  }, [bid])
  const handleLeave = useCallback((): void => {
    const current = gameRef.current
    if (current) leaveGame(current.gameId)
  }, [leaveGame])
  const handlePass = useCallback((): boolean => {
    const current = gameRef.current
    return current ? pass(current) : false
  }, [pass])
  const handlePlay = useCallback((cards: number[]): boolean => {
    const current = gameRef.current
    return current ? play(current, cards) : false
  }, [play])
  const handleRematch = useCallback((): void => {
    const current = gameRef.current
    if (current) joinMatch(current.tier)
  }, [joinMatch])
  const handleSetHosted = useCallback((hosted: boolean): boolean => {
    const current = gameRef.current
    return current ? setHosted(current, hosted) : false
  }, [setHosted])

  if (game !== null) {
    const rawSeat = game.playerIds.indexOf(playerId ?? '')
    const mySeat = rawSeat >= 0 ? rawSeat : 0
    const gameTierMeta = getDouDiZhuTierMeta(game.tier)
    const canRematch = mySpiritStones >= gameTierMeta.requiredStones
    return (
      <DouDiZhuTable
        canRematch={canRematch}
        game={game}
        mySeat={mySeat}
        onBid={handleBid}
        onLeave={handleLeave}
        onPass={handlePass}
        onPlay={handlePlay}
        onRematch={handleRematch}
        onSetHosted={handleSetHosted}
      />
    )
  }

  const selectedMeta = getDouDiZhuTierMeta(selectedTier)
  const meetsRequirement = mySpiritStones >= selectedMeta.requiredStones
  const isMatchingSelected = matchingTier === selectedMeta.tier
  const matchingMeta = matchingTier !== null ? getDouDiZhuTierMeta(matchingTier) : null
  const matchingCount = matchingTier !== null ? (queueCounts[matchingTier - 1] ?? 0) : 0
  const otherQueuedCount = queueCounts.reduce(
    (sum, count, idx) => (idx + 1 === selectedMeta.tier ? sum : sum + (count > 0 ? count : 0)),
    0,
  )

  return (
    <div className="ddz-lobby">
      <section className="party-card ddz-match-panel">
        <div className="ddz-match-head">
          <div className="ddz-match-title">
            <h3>{t('social.doudizhu.title')}</h3>
            <DouDiZhuTierSelect
              matchingTier={matchingTier}
              mySpiritStones={mySpiritStones}
              onSelect={setSelectedTier}
              queueCounts={queueCounts}
              selectedTier={selectedMeta.tier}
            />
            {matchingMeta !== null && !isMatchingSelected ? (
              <span className="ddz-matching-pill" role="status">
                {t('social.doudizhu.matchingBanner', {
                  tier: t(`social.doudizhu.tier.${matchingMeta.key}`),
                  count: Math.max(1, matchingCount),
                })}
              </span>
            ) : otherQueuedCount > 0 ? (
              <span className="ddz-other-queue-pill">
                {t('social.doudizhu.otherQueues', { count: otherQueuedCount })}
              </span>
            ) : null}
          </div>
          <button className="ddz-rules-btn" onClick={() => setRulesOpen(true)} type="button">
            {t('social.doudizhu.rules')}
          </button>
        </div>

        <div className="ddz-match-bar">
          <div className="ddz-stat-strip">
            <span className="ddz-stat-pill">
              <span className="ddz-stat-label">{t('social.doudizhu.stake')}</span>
              <ItemIcon itemId="currency.spirit-stone" />
              <UnitNumber tooltipLabel={t('social.doudizhu.stake')} value={selectedMeta.baseStake} />
            </span>
            <FloatingTooltip placement="top" title={t('social.doudizhu.matchHint')} tone="gold">
              <span className="ddz-stat-pill is-help">
                <span className="ddz-stat-label">{t('social.doudizhu.escrowShort')}</span>
                <ItemIcon itemId="currency.spirit-stone" />
                <UnitNumber disableTooltip value={selectedMeta.requiredStones} />
              </span>
            </FloatingTooltip>
            <span className={`ddz-stat-pill${!meetsRequirement ? ' is-insufficient' : ''}`}>
              <span className="ddz-stat-label">{t('social.doudizhu.availableShort')}</span>
              <ItemIcon itemId="currency.spirit-stone" />
              <UnitNumber tooltipLabel={t('social.doudizhu.myStones')} value={mySpiritStones} />
            </span>
          </div>

          <div className="ddz-match-actions">
            {!meetsRequirement && !isMatchingSelected && (
              <span className="ddz-insufficient-note">{t('social.doudizhu.insufficientStones')}</span>
            )}
            {matchingMeta !== null && !isMatchingSelected && (
              <button onClick={() => { cancelMatch() }} type="button">{t('social.doudizhu.cancelMatch')}</button>
            )}
            {isMatchingSelected ? (
              <button onClick={() => { cancelMatch() }} type="button">{t('social.doudizhu.cancelMatch')}</button>
            ) : (
              <button
                className="confirm-primary"
                disabled={!meetsRequirement}
                onClick={() => { joinMatch(selectedMeta.tier) }}
                type="button"
              >
                {matchingTier !== null ? t('social.doudizhu.switchMatch') : t('social.doudizhu.startMatch')}
              </button>
            )}
          </div>
        </div>
      </section>

      <Modal labelledBy="ddz-lobby-rules-title" onClose={() => setRulesOpen(false)} open={rulesOpen} size="small">
        <h2 id="ddz-lobby-rules-title">{t('social.doudizhu.rules')}</h2>
        <p>{t('social.doudizhu.rulesText')}</p>
      </Modal>
    </div>
  )
})

/** GET /api/v1/invitation 的响应形态（HTTP 低频拉取，不进 WebSocket 协议帧）。 */
interface InvitationOverviewDto {
  inviteCode: string
  inviteeCount: number
  invitees: {
    displayName: string
    highestRealmLevel: number
    qiRewarded: boolean
    foundationRewarded: boolean
    createdAt: string
  }[]
  invitedByName: string | null
}

/**
 * 邀请面板 (InviteView)：展示专属邀请码/邀请链接并提供一键复制，
 * 下方列出被邀请人境界进度与练气/筑基里程碑达成状态；数据来自 GET /api/v1/invitation。
 */
const InviteView = memo(function InviteView(): React.JSX.Element | null {
  const t = useT()
  const locale = useI18nStore(state => state.locale)
  const selfPlayerId = useGameStore(state => state.playerId)
  const [overview, setOverview] = useState<InvitationOverviewDto | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    const sessionGen = getSessionGeneration()
    const controller = new AbortController()
    setOverview(null)
    setLoadFailed(false)
    requestJson<InvitationOverviewDto>('/api/v1/invitation', { signal: controller.signal })
      .then(dto => {
        if (!mountedRef.current || controller.signal.aborted || sessionGen !== getSessionGeneration()) return
        setOverview(dto)
        setLoadFailed(false)
      })
      .catch(() => {
        if (!mountedRef.current || controller.signal.aborted || sessionGen !== getSessionGeneration()) return
        setLoadFailed(true)
      })
    return () => {
      mountedRef.current = false
      controller.abort()
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [selfPlayerId])

  const inviteLink = overview ? `${window.location.origin}${window.location.pathname}?invite=${encodeURIComponent(overview.inviteCode)}` : ''

  const handleCopy = async (key: 'code' | 'link', text: string) => {
    const sessionGen = getSessionGeneration()
    const copied = await copyTextToClipboard(text)
    if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    if (!copied) {
      copyTimerRef.current = null
      setCopiedKey(null)
      useGameStore.getState().setNotice(t('combat.chat.messageCopyFailed'))
      return
    }
    setCopiedKey(key)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopiedKey(null)
    }, 1600)
  }

  if (loadFailed) return <div className="party-card"><p className="party-card-desc">{t('social.invite.loadFailed')}</p></div>
  if (overview === null) return null

  return (
    <div className="invite-panel">
      <div className="party-card">
        <h3>{t('social.invite.title')}</h3>
        <div className="invite-row">
          <span className="invite-label">{t('social.invite.codeLabel')}</span>
          <code className="invite-code copyable-text">{overview.inviteCode}</code>
          <button type="button" className="invite-copy-btn" onClick={() => handleCopy('code', overview.inviteCode)}>
            {copiedKey === 'code' ? t('social.invite.copied') : t('social.invite.copy')}
          </button>
        </div>
        <div className="invite-row">
          <span className="invite-label">{t('social.invite.linkLabel')}</span>
          <code className="invite-code invite-code--link copyable-text">{inviteLink}</code>
          <button type="button" className="invite-copy-btn" onClick={() => handleCopy('link', inviteLink)}>
            {copiedKey === 'link' ? t('social.invite.copied') : t('social.invite.copy')}
          </button>
        </div>
        {overview.invitedByName !== null && (
          <p className="party-card-desc">{t('social.invite.invitedBy', { name: overview.invitedByName })}</p>
        )}
      </div>

      <div className="party-card">
        <h3>{t('social.invite.rulesTitle')}</h3>
        <p className="party-card-desc"><RichTemplateText template={t('social.invite.rewardSignup')} /></p>
        <p className="party-card-desc"><RichTemplateText template={t('social.invite.rewardQi')} /></p>
        <p className="party-card-desc"><RichTemplateText template={t('social.invite.rewardFoundation')} /></p>
      </div>

      <div className="party-card">
        <h3>{t('social.invite.listTitle', { count: overview.inviteeCount })}</h3>
        {overview.invitees.length === 0 ? (
          <p className="party-card-desc">{t('social.invite.empty')}</p>
        ) : (
          <div className="invite-list">
            {overview.invitees.map(invitee => (
              <div className="invite-list-row" key={invitee.displayName}>
                <span className="invite-name">{invitee.displayName}</span>
                <span className="invite-realm">{calculateRealmInfo(0, invitee.highestRealmLevel).minorName}</span>
                <span className={`invite-milestone${invitee.qiRewarded ? ' is-done' : ''}`}>{t('social.invite.milestoneQi')}</span>
                <span className={`invite-milestone${invitee.foundationRewarded ? ' is-done' : ''}`}>{t('social.invite.milestoneFoundation')}</span>
                <span className="invite-date">{new Date(invitee.createdAt).toLocaleDateString(locale)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
})

/** 同道的队伍面板内容：在队展示队伍管理与共战槽位，未组队展示组队大厅/匹配/创建。 */
export const PartyPage = memo(function PartyPage(): React.JSX.Element {
  const t = useT()
  const party = useSocialStore(state => state.party)
  const maps = useGameStore(state => state.maps)

  // 节点标签表：nodeId →「区域 · 地点」，选项与展示徽标共用同一解析口径。
  const nodeNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const map of maps) {
      const mapLabel = resolveLocalizedEntityName(t, 'location', map.mapId, map.name)
      for (const node of map.nodes) {
        names.set(node.nodeId, `${mapLabel} · ${resolveLocalizedEntityName(t, 'location', node.nodeId, node.name)}`)
      }
    }
    return names
  }, [maps, t])

  return (
    <div className="social-page-body party-page-body">
      {party ? <PartyView nodeNames={nodeNames} /> : <PartylessView nodeNames={nodeNames} />}
    </div>
  )
})

/** 同道页承载队伍、对弈、宗门、攻略与邀请；二级页签统一由桌面侧栏或竖屏底部导航承载。 */
export const SocialPage = memo(function SocialPage(): React.JSX.Element {
  const socialSubTab = useUiStore(state => state.socialSubTab)
  const douDiZhuGame = useSocialStore(state => state.douDiZhuGame)
  const isZongmen = socialSubTab === 'zongmen'
  const isDongfu = socialSubTab === 'dongfu'
  const isDoudizhuTable = socialSubTab === 'doudizhu' && douDiZhuGame !== null

  return (
    <section className={`panel social-page${isZongmen || isDongfu ? ' is-zongmen' : ''}${isDoudizhuTable ? ' is-doudizhu-table' : ''}`}>
      {socialSubTab === 'party' && <PartyPage />}
      {socialSubTab === 'arena' && <ArenaPage />}
      {socialSubTab === 'doudizhu' && (
        <div className={`social-page-body${douDiZhuGame !== null ? ' is-doudizhu-game' : ''}`}>
          <DouDiZhuPage />
        </div>
      )}
      {isZongmen && <div className="social-page-body"><ZongmenPage /></div>}
      {isDongfu && <div className="social-page-body"><DongfuPage /></div>}
      {socialSubTab === 'guide' && <div className="social-page-body"><GuidePage /></div>}
      {socialSubTab === 'invite' && <div className="social-page-body"><InviteView /></div>}
    </section>
  )
})
