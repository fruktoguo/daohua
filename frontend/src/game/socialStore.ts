import { create } from 'zustand'
import { getT } from '../i18n'
import type {
  FriendDto,
  FriendRequestDto,
  DouDiZhuGameDto,
  DouDiZhuInteractionDto,
  NearbyPlayerDto,
  PartyDto,
  PartyInvitationDto,
  PartyLobbyDto,
  PartySeekerDto,
  PlayerCardDto,
  RespawnPolicyCommandPayload,
  SocialActionDto,
  SocialListPatchDto,
  SocialPresenceDeltaDto,
  SocialStateDto,
  ValuationBreakdownDto,
} from '../network/protocol'
import type { BattleReport, RespawnPolicy } from './types'
import { gameClient } from '../network/gameClient'
import { useGameStore } from './gameStore'
import { EMPTY_DOUDIZHU_QUEUE_COUNTS, normalizeDouDiZhuGame, normalizeDouDiZhuQueueCounts } from '../components/doudizhu/doudizhuState'

/** 队伍开启槽位数下限（§21.13：2~5） */
export const PARTY_OPEN_SLOTS_MIN = 2
/** 队伍开启槽位数默认值（总纲 §21.13：3 人） */
export const PARTY_OPEN_SLOTS_DEFAULT = 3
/** 队伍开启槽位数上限 */
export const PARTY_OPEN_SLOTS_MAX = 5

/** 所有下标基于同一份旧列表。一次遍历生成新列表，保留未变行的引用，拒绝越界或重叠的区间。 */
function patchPresenceRows<T extends { playerId: string }>(before: readonly T[], patches: SocialListPatchDto<T>[]): T[] {
  if (!Array.isArray(patches) || !patches.length) throw new Error(getT()('common.net.parsePacketFailed'))
  const next: T[] = []
  let cursor = 0
  for (const { start, removeCount, items } of patches) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(removeCount) || start < cursor || removeCount < 0
      || start + removeCount > before.length || !Array.isArray(items)
      || items.some(item => typeof item?.playerId !== 'string' || !item.playerId)) {
      throw new Error(getT()('common.net.parsePacketFailed'))
    }
    while (cursor < start) next.push(before[cursor++])
    cursor += removeCount
    for (const item of items) next.push(item)
  }
  while (cursor < before.length) next.push(before[cursor++])
  return next
}


/** 队伍成员当前行动收益缓存项 */
export interface TeammateReportEntry {
  report: BattleReport | null
  loading: boolean
  updatedAtMs: number
  error: string | null
}

type SimulatorCardListener = (card: PlayerCardDto) => void
const scheduleTimer = (fn: () => void, ms: number) =>
  typeof window !== 'undefined' ? window.setTimeout(fn, ms) : globalThis.setTimeout(fn, ms)
const cancelTimer = (id: ReturnType<typeof globalThis.setTimeout>) => {
  if (typeof window !== 'undefined') window.clearTimeout(id as unknown as number)
  else globalThis.clearTimeout(id)
}

type CardRequest = { playerId: string; timer: ReturnType<typeof globalThis.setTimeout> } & (
  { kind: 'modal' } | { kind: 'teammate' } | { kind: 'simulator'; onCard: SimulatorCardListener }
)
const pendingCards = new Map<string, CardRequest>()

function takeCardRequest(requestId: string) {
  const pending = pendingCards.get(requestId)
  if (pending) {
    pendingCards.delete(requestId)
    cancelTimer(pending.timer)
  }
  return pending
}

function trackCardRequest(
  requestId: string,
  request: { playerId: string } & ({ kind: 'modal' } | { kind: 'teammate' } | { kind: 'simulator'; onCard: SimulatorCardListener }),
): void {
  const timer = scheduleTimer(() => {
    useSocialStore.getState().failCardRequest(requestId, 'timeout')
  }, CARD_REQUEST_TIMEOUT_MS)
  pendingCards.set(requestId, { ...request, timer })
}
const CARD_REQUEST_TIMEOUT_MS = 15_000
/**
 * 社交状态接口（好友、申请、队伍、匹配登记、附近修士）。
 * 数据完全来自服务端下发的 SocialState / PartyLobby 帧：客户端不做任何本地推演，
 * 只维护「好友频道当前选中的私聊对象」这类纯视图状态。
 */
interface SocialStore {
  /** 服务端校验后广播的同桌短暂互动。 */
  douDiZhuInteractions: readonly DouDiZhuInteractionDto[]
  /** 当前活跃或尚未关闭结算面板的斗地主牌局投影；无牌局为 null */
  douDiZhuGame: DouDiZhuGameDto | null
  /** 本人正在排队匹配的斗地主阶位（1~8）；未在队列中为 null */
  douDiZhuMatchingTier: number | null
  /** 八阶（1~8）当前匹配人数列表（固定 8 项） */
  douDiZhuQueueCounts: readonly number[]
  /** 好友列表 */
  friends: readonly FriendDto[]
  /** 收到的好友申请 */
  incomingRequests: readonly FriendRequestDto[]
  /** 发出的好友申请 */
  outgoingRequests: readonly FriendRequestDto[]
  /** 所在队伍；未组队为 null */
  party: PartyDto | null
  /** 等待本人就绪或取消就绪回执的准备代次。 */
  readyPendingGeneration: string | null
  /** 确认解锁的会话 ID；不持久化，散场后清除。 */
  unlockedPartyLoadoutSessionId: string | null
  unlockPartyLoadout: (sessionId: string) => void
  /** 待处理的队伍邀请 */
  partyInvitation: PartyInvitationDto | null
  /** 本人「匹配中」散人登记；未登记为 null */
  seeking: PartySeekerDto | null
  /** 同节点在线修士（含自己） */
  nearbyPlayers: readonly NearbyPlayerDto[]
  /** 最近一次组队大厅查询结果（PartyLobby 帧，服务端权威视图） */
  lobby: PartyLobbyDto | null
  /** 大厅回执携带的本人身家；尚未查询过为 null */
  myValuation: number | null
  /** 大厅回执或同节点自身投影携带的本人身家细分；尚未获取时为 null */
  myValuationBreakdown: ValuationBreakdownDto | null
  /** 当前展示的角色信息卡（PlayerCard 帧应答，含 error 字段的失败应答）；未打开为 null */
  playerCard: PlayerCardDto | null
  /** 角色信息卡在途请求 ID：请求已发出、应答未回，弹窗处于加载态；空闲为 null */
  playerCardRequestId: string | null
  playerCardError: { playerId: string; code: string } | null
  /** 好友频道当前选中的私聊对象玩家 ID */
  activeFriendId: string | null
  /** 队伍成员当前行动收益缓存（键为 playerId） */
  teammateReports: Readonly<Record<string, TeammateReportEntry>>
  /** 请求指定队伍成员的当前行动收益（复用 PlayerCardRequest） */
  requestTeammateReport: (playerId: string) => void
  /**
   * 请求指定队伍成员的完整角色信息卡，供战斗模拟器导入其功法/装备/消耗品/属性面板（复用 PlayerCardRequest）。
   * 应答经 <paramref name="onCard"/> 一次性投递，不打开角色信息卡弹窗；断线发送失败返回 false。
   */
  requestSimulatorCard: (playerId: string, onCard: SimulatorCardListener) => boolean
  /** 应用服务端下发的社交状态 */
  applyState: (state: SocialStateDto) => void
  /** 只更新在场信息，不重置邀请、待确认的就绪选择和进行中的对弈。 */
  applyPresenceDelta: (delta: SocialPresenceDeltaDto) => void
  /** 应用服务端下发的大厅视图（整体替换） */
  applyLobby: (lobby: PartyLobbyDto) => void
  /** 发起角色信息卡查询（§21.14）：发送成功即进入加载态，失败不打开弹窗 */
  requestPlayerCard: (playerId: string) => void
  /** 应用 PlayerCard 帧：仅接收与在途请求 ID 匹配的应答，迟到旧应答直接丢弃 */
  applyPlayerCard: (card: PlayerCardDto) => void
  failCardRequest: (requestId: string, code: string) => void
  /** 关闭角色信息卡并清理在途角色卡弹窗请求 */
  closePlayerCard: () => void
  /** 连接中断时统一清理所有在途名片/队友战报/模拟器导入请求，防止加载态永挂 */
  cancelPendingCardRequests: () => void
  /** 选择好友频道的私聊对象 */
  setActiveFriend: (playerId: string | null) => void
  /** 清空社交状态（登出/断线重连前） */
  reset: () => void
  /**
   * 本人切换为已准备（party.ready 社交指令）。
   * 无队伍、本人已准备或会话进行中（阵容锁定）时不派发，返回 false。
   */
  readyParty: (presets: Pick<SocialActionDto, 'presetId' | 'bossPresetId' | 'duelPresetId' | 'bringYuanshen'>) => boolean
  /**
   * 本人取消准备（party.unready 社交指令）。
   * 无队伍或本人未准备时不派发；会话进行中取消即触发全队散场（服务端裁决），仍允许派发。
   */
  unreadyParty: (expectedSessionId?: string) => boolean
  /**
   * 队长设置开启槽位数（party.slots 社交指令，party 载荷携带 openSlots）。
   * 校验：整数且 2~5、不得低于当前队员数（§21.13.5 收窄需先移出成员）；不合法返回 false。
   */
  setPartySlots: (openSlots: number) => boolean
  /**
   * 队长切换队伍斗法开关（party.update 社交指令，party 载荷携带 pvpEnabled）。
   * §7.10.4：整队作为一个匹配单位参与 PVP 撮合；仅讨伐目标可置位、仅队长可改，
   * 会话存续期间修改由服务端裁决散场重建。非队长/非讨伐/同值不派发，返回 false。
   */
  setPartyPvp: (pvpEnabled: boolean) => boolean
  /** 切换本人秘境助战模式开关（party.assist 社交指令；免耗体力且无收益） */
  setPartyAssist: (assistMode: boolean) => boolean
  /** 应用 HTTP 轮询或推送的斗地主八阶匹配人数快照。 */
  applyDouDiZhuQueues: (payload: { matchingTier?: number | null; queueCounts?: readonly number[] | null }) => void
  /** 加入指定阶位（1~8）的全局斗地主匹配队列。 */
  joinDouDiZhuMatch: (tier: number) => boolean
  /** 取消本人当前的斗地主匹配排队。 */
  cancelDouDiZhuMatch: () => boolean
  /** 关闭已结束的斗地主赛后结算面板并返回匹配页。 */
  leaveDouDiZhu: (gameId?: string | null) => boolean
  /** 提交当前牌局版本的叫地主/抢地主/放弃。 */
  bidDouDiZhu: (game: DouDiZhuGameDto, bidAction: 'pass' | 'call' | 'rob') => boolean
  /** 提交当前牌局版本与所选牌。 */
  playDouDiZhu: (game: DouDiZhuGameDto, cards: readonly number[]) => boolean
  /** 提交当前牌局版本的不出操作。 */
  passDouDiZhu: (game: DouDiZhuGameDto) => boolean
  /** 本人切换斗地主托管；开启当前回合托管后由服务端立即出牌。 */
  setDouDiZhuHosted: (game: DouDiZhuGameDto, hosted: boolean) => boolean
  /** 道具与快捷话语不携带牌局版本，避免干扰并发出牌。 */
  interactDouDiZhu: (game: DouDiZhuGameDto, targetId: string, interaction: string) => boolean
  /**
   * 本人设定组队讨伐的复活时机策略（respawn.policy 命令，写本人 settings，不影响队友）。
   * 校验：策略为三值之一；`target-ally-alive` 必须指定当前队伍中的其他成员（不能是自己）。
   * 目标无变化时不派发，返回 false。
   */
  setRespawnPolicy: (policy: RespawnPolicy, targetPlayerId?: string | null) => boolean
}

const EMPTY: Pick<SocialStore, 'douDiZhuInteractions' | 'douDiZhuGame' | 'douDiZhuMatchingTier' | 'douDiZhuQueueCounts' | 'friends' | 'incomingRequests' | 'outgoingRequests' | 'party' | 'readyPendingGeneration' | 'unlockedPartyLoadoutSessionId' | 'partyInvitation' | 'seeking' | 'nearbyPlayers' | 'lobby' | 'myValuation' | 'myValuationBreakdown' | 'playerCard' | 'playerCardRequestId' | 'playerCardError' | 'activeFriendId' | 'teammateReports'> = {
  douDiZhuInteractions: [],
  douDiZhuGame: null,
  douDiZhuMatchingTier: null,
  douDiZhuQueueCounts: EMPTY_DOUDIZHU_QUEUE_COUNTS,
  friends: [],
  incomingRequests: [],
  outgoingRequests: [],
  party: null,
  readyPendingGeneration: null,
  unlockedPartyLoadoutSessionId: null,
  partyInvitation: null,
  seeking: null,
  nearbyPlayers: [],
  lobby: null,
  myValuation: null,
  myValuationBreakdown: null,
  playerCard: null,
  playerCardRequestId: null,
  playerCardError: null,
  activeFriendId: null,
  teammateReports: {},
}

export function selectPartyLoadoutLocked(state: Pick<SocialStore, 'party' | 'unlockedPartyLoadoutSessionId'>): boolean {
  const sessionId = state.party?.activeSession?.sessionId
  return sessionId !== undefined && sessionId !== state.unlockedPartyLoadoutSessionId
}

/**
 * 社交状态全局 Zustand Store。
 * 注意：选中好友在被删除或不再是好友时自动回落为 null，避免聊天面板停留在失效会话。
 */
export const useSocialStore = create<SocialStore>((set, get) => ({
  ...EMPTY,
  unlockPartyLoadout: sessionId => {
    if (get().party?.activeSession?.sessionId === sessionId) {
      set({ unlockedPartyLoadoutSessionId: sessionId })
    }
  },
  applyState: state => set(current => {
    const friends = Array.isArray(state.friends) ? state.friends : []
    const stillFriend = current.activeFriendId !== null && friends.some(friend => friend.playerId === current.activeFriendId)
    const rawMatchingTier = state.douDiZhuMatchingTier
    const matchingTier = typeof rawMatchingTier === 'number' && Number.isFinite(rawMatchingTier) && rawMatchingTier >= 1 && rawMatchingTier <= 8
      ? Math.trunc(rawMatchingTier)
      : null
    const nextParty = state.party ?? null
    const selfId = gameClient.playerId || useGameStore.getState().playerId
    const selfMember = Array.isArray(nextParty?.members)
      ? nextParty.members.find(member => member.playerId === selfId)
      : undefined
    const nextReadyPending = nextParty && !nextParty.activeSession && selfMember?.preparationGeneration === current.readyPendingGeneration
      ? current.readyPendingGeneration
      : null
    return {
      friends,
      incomingRequests: Array.isArray(state.incomingRequests) ? state.incomingRequests : [],
      outgoingRequests: Array.isArray(state.outgoingRequests) ? state.outgoingRequests : [],
      party: nextParty,
      readyPendingGeneration: nextReadyPending,
      unlockedPartyLoadoutSessionId: state.party?.activeSession?.sessionId === current.unlockedPartyLoadoutSessionId
        ? current.unlockedPartyLoadoutSessionId : null,
      douDiZhuInteractions: state.douDiZhuInteractions ?? [],
      douDiZhuGame: normalizeDouDiZhuGame(state.douDiZhuGame),
      douDiZhuMatchingTier: matchingTier,
      douDiZhuQueueCounts: normalizeDouDiZhuQueueCounts(state.douDiZhuQueueCounts),
      partyInvitation: state.partyInvitation ?? null,
      seeking: state.seeking ?? null,
      nearbyPlayers: Array.isArray(state.nearbyPlayers) ? state.nearbyPlayers : [],
      activeFriendId: stillFriend ? current.activeFriendId : null,
      myValuation: (() => {
        const myId = useGameStore.getState().playerId
        const me = myId ? state.nearbyPlayers?.find(p => p.playerId === myId) : null
        return me?.valuation ?? current.myValuation
      })(),
      myValuationBreakdown: (() => {
        const myId = useGameStore.getState().playerId
        const me = myId ? state.nearbyPlayers?.find(p => p.playerId === myId) : null
        return me?.valuationBreakdown ?? current.myValuationBreakdown
      })(),
    }
  }),
  applyPresenceDelta: delta => set(current => {
    if (!delta.nearbyPlayers && !delta.friends && !delta.partyMembers) throw new Error(getT()('common.net.parsePacketFailed'))
    const friends = delta.friends ? patchPresenceRows(current.friends, delta.friends) : current.friends
    const nearbyPlayers = delta.nearbyPlayers ? patchPresenceRows(current.nearbyPlayers, delta.nearbyPlayers) : current.nearbyPlayers
    let party = current.party
    if (delta.partyMembers) {
      if (!party) throw new Error(getT()('common.net.parsePacketFailed'))
      party = { ...party, members: patchPresenceRows(party.members, delta.partyMembers) }
    }
    const myId = useGameStore.getState().playerId
    const me = delta.nearbyPlayers && myId ? nearbyPlayers.find(entry => entry.playerId === myId) : null
    return {
      friends, nearbyPlayers, party,
      myValuation: me?.valuation ?? current.myValuation,
      myValuationBreakdown: me?.valuationBreakdown ?? current.myValuationBreakdown,
    }
  }),
  applyDouDiZhuQueues: payload => set(current => {
    const nextTier = payload.matchingTier === undefined
      ? current.douDiZhuMatchingTier
      : typeof payload.matchingTier === 'number' && Number.isFinite(payload.matchingTier) && payload.matchingTier >= 1 && payload.matchingTier <= 8
        ? Math.trunc(payload.matchingTier)
        : null
    return {
      douDiZhuMatchingTier: nextTier,
      douDiZhuQueueCounts: normalizeDouDiZhuQueueCounts(payload.queueCounts),
    }
  }),
  applyLobby: lobby => set({
    lobby: {
      ...lobby,
      parties: Array.isArray(lobby.parties)
        ? lobby.parties.map(entry => ({
            ...entry,
            openSlots: typeof entry.openSlots === 'number' && Number.isFinite(entry.openSlots)
              ? Math.trunc(entry.openSlots)
              : null,
          }))
        : [],
    },
    myValuation: lobby.myValuation,
    myValuationBreakdown: lobby.myValuationBreakdown ?? null,
  }),
  requestPlayerCard: playerId => {
    const previousId = get().playerCardRequestId
    if (previousId) takeCardRequest(previousId)
    const requestId = gameClient.requestPlayerCard(playerId)
    if (requestId) trackCardRequest(requestId, { kind: 'modal', playerId })
    set({ playerCard: null, playerCardRequestId: requestId, playerCardError: requestId ? null : { playerId, code: 'offline' } })
  },
  requestTeammateReport: playerId => {
    const previous = get().teammateReports[playerId]
    if (previous?.loading) return
    const requestId = gameClient.requestPlayerCard(playerId)
    if (requestId) trackCardRequest(requestId, { kind: 'teammate', playerId })
    set(curr => ({ teammateReports: { ...curr.teammateReports, [playerId]: {
      report: previous?.report ?? null,
      updatedAtMs: previous?.updatedAtMs ?? 0,
      loading: requestId !== null,
      error: requestId ? null : 'offline',
    } } }))
  },
  requestSimulatorCard: (playerId, onCard) => {
    const requestId = gameClient.requestPlayerCard(playerId)
    if (!requestId) return false
    trackCardRequest(requestId, { kind: 'simulator', playerId, onCard })
    return true
  },
  applyPlayerCard: card => {
    const expected = pendingCards.get(card.requestId)
    if (!expected) return
    if (expected.kind === 'simulator' && card.error) {
      takeCardRequest(card.requestId)
      expected.onCard(card)
      return
    }
    if (card.error || card.playerId !== expected.playerId) {
      get().failCardRequest(card.requestId, card.error || 'invalid')
      return
    }
    takeCardRequest(card.requestId)
    if (expected.kind === 'simulator') {
      expected.onCard(card)
    } else if (expected.kind === 'teammate') {
      set(curr => ({ teammateReports: { ...curr.teammateReports, [expected.playerId]: {
        report: card.currentReport ?? null, loading: false, updatedAtMs: Date.now(), error: null,
      } } }))
    } else if (get().playerCardRequestId === card.requestId) {
      set({ playerCard: card, playerCardRequestId: null, playerCardError: null })
    }
  },
  failCardRequest: (requestId, code) => {
    const pending = takeCardRequest(requestId)
    if (!pending) return
    const { playerId } = pending
    if (pending.kind === 'modal' && get().playerCardRequestId === requestId) {
      set({ playerCard: null, playerCardRequestId: null, playerCardError: { playerId, code } })
    } else if (pending.kind === 'teammate') {
      set(curr => ({ teammateReports: { ...curr.teammateReports, [playerId]: {
        ...curr.teammateReports[playerId], loading: false, error: code,
      } } }))
    }
  },
  closePlayerCard: () => {
    const requestId = get().playerCardRequestId
    if (requestId) takeCardRequest(requestId)
    set({ playerCard: null, playerCardRequestId: null, playerCardError: null })
  },
  cancelPendingCardRequests: () => {
    for (const requestId of pendingCards.keys()) get().failCardRequest(requestId, 'offline')
  },
  setActiveFriend: activeFriendId => set({ activeFriendId }),
  reset: () => {
    for (const requestId of pendingCards.keys()) takeCardRequest(requestId)
    set({ ...EMPTY })
  },
  readyParty: ({ presetId, bossPresetId, duelPresetId, bringYuanshen }) => {
    const party = get().party
    if (!party || party.activeSession) return false
    const self = party.members.find(member => member.playerId === gameClient.playerId)
    const generation = self?.preparationGeneration
    if (!generation || self.ready || get().readyPendingGeneration === generation) return false
    const done = () => {
      if (get().readyPendingGeneration === generation) set({ readyPendingGeneration: null })
    }
    set({ readyPendingGeneration: generation })
    const sent = gameClient.sendSocialAction('party.ready', undefined, undefined, {
      partyId: party.partyId, preparationGeneration: generation, presetId, bringYuanshen,
      bossPresetId: party.activityKind === 'combat' || party.activityKind === 'any' ? bossPresetId : undefined,
      duelPresetId: party.activityKind === 'combat' && party.pvpEnabled ? duelPresetId : undefined,
    }, done)
    if (!sent) done()
    return sent
  },
  unreadyParty: expectedSessionId => {
    const party = get().party
    if (!party || (expectedSessionId !== undefined && party.activeSession?.sessionId !== expectedSessionId)) return false
    const self = party.members.find(member => member.playerId === gameClient.playerId)
    const generation = self?.preparationGeneration
    if (!generation || !self.ready || get().readyPendingGeneration === generation) return false
    const done = () => {
      if (get().readyPendingGeneration === generation) set({ readyPendingGeneration: null })
    }
    set({ readyPendingGeneration: generation })
    const sent = gameClient.sendSocialAction('party.unready', undefined, undefined, {
      partyId: party.partyId, preparationGeneration: generation,
    }, done)
    if (!sent) done()
    return sent
  },
  setPartySlots: openSlots => {
    const party = get().party
    if (!party || party.leaderId !== gameClient.playerId) return false
    if (!Number.isInteger(openSlots) || openSlots < PARTY_OPEN_SLOTS_MIN || openSlots > PARTY_OPEN_SLOTS_MAX) return false
    if (openSlots < occupiedPartySeats(party.members)) return false
    if (openSlots === party.openSlots) return false
    return gameClient.sendSocialAction('party.slots', undefined, undefined, { party: { openSlots } })
  },
  setPartyPvp: pvpEnabled => {
    const party = get().party
    if (!party || party.leaderId !== gameClient.playerId) return false
    if (party.activityKind !== 'combat') return false
    if (party.pvpEnabled === pvpEnabled) return false
    return gameClient.sendSocialAction('party.update', undefined, undefined, { party: { pvpEnabled } })
  },
  setPartyAssist: assistMode => {
    const party = get().party
    if (!party) return false
    const self = party.members.find(member => member.playerId === gameClient.playerId)
    if (self && Boolean(self.assistMode) === assistMode) return false
    return gameClient.sendSocialAction('party.assist', undefined, undefined, { assistMode })
  },
  joinDouDiZhuMatch: tier => {
    if (!Number.isInteger(tier) || tier < 1 || tier > 8) return false
    const game = get().douDiZhuGame
    if (game?.phase === 'bidding' || game?.phase === 'playing') return false
    return gameClient.sendSocialAction('doudizhu.match.join', undefined, undefined, { douDiZhuTier: tier })
  },
  cancelDouDiZhuMatch: () => gameClient.sendSocialAction('doudizhu.match.cancel'),
  leaveDouDiZhu: gameId => gameClient.sendSocialAction(
    'doudizhu.leave',
    undefined,
    undefined,
    gameId ? { gameId } : undefined,
  ),
  bidDouDiZhu: (game, bidAction) => gameClient.sendSocialAction('doudizhu.bid', undefined, undefined, {
    gameId: game.gameId, gameVersion: game.version, bidAction,
  }),
  playDouDiZhu: (game, cards) => cards.length > 0 && gameClient.sendSocialAction('doudizhu.play', undefined, undefined, {
    gameId: game.gameId, gameVersion: game.version, cards: [...cards],
  }),
  passDouDiZhu: game => gameClient.sendSocialAction('doudizhu.pass', undefined, undefined, {
    gameId: game.gameId, gameVersion: game.version,
  }),
  setDouDiZhuHosted: (game, hosted) => gameClient.sendSocialAction(
    hosted ? 'doudizhu.host' : 'doudizhu.unhost', undefined, undefined, {
      gameId: game.gameId, gameVersion: game.version,
    }),
  interactDouDiZhu: (game, targetId, interaction) => gameClient.sendSocialAction('doudizhu.interact', targetId, undefined, {
    gameId: game.gameId, interaction,
  }),
  setRespawnPolicy: (policy, targetPlayerId) => {
    // 复活策略是玩家自己的设置：不校验队伍、不校验队长，本人存什么就是什么。
    // 「指定队友存活」的观察对象允许先于组队设定（离线设置、换队后沿用），
    // 是否真在会话名册内由战斗侧按成员序解析，不在册时退化为直接复活。
    const target = policy === 'target-ally-alive' ? (targetPlayerId ?? null) : null
    if (policy === 'target-ally-alive' && target === null) return false
    // 与服务端下发状态同值时不派发，避免每次点击都产生一次无意义写盘与快照推送。
    const current = useGameStore.getState()
    const selfId = gameClient.playerId || current.playerId
    if (policy === 'target-ally-alive' && target === selfId) return false
    if (current.respawnPolicy === policy && current.respawnTargetPlayerId === target) return false
    const payload: RespawnPolicyCommandPayload = target === null ? { policy } : { policy, targetPlayerId: target }
    return gameClient.sendCommand('respawn.policy', payload)
  },
}))

/** 元神随队占战斗席位，但不能作为独立账号接受邀请或被踢出。 */
export function occupiedPartySeats(members: readonly { bringYuanshen?: boolean }[]): number {
  return members.reduce((count, member) => count + (member.bringYuanshen ? 2 : 1), 0)
}
