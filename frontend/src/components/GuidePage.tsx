import { isFabao } from '../game/fabaoAssets'
import '../styles/guide.css'
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  acceptQuestionComment,
  createForumComment,
  createGuidePost,
  deleteForumComment,
  deleteGuidePost,
  fetchGuideDetail,
  fetchGuideList,
  resolveApiErrorMessage,
  setGuidePostLike,
  setTradePostStatus,
  tipForumCommentMerit,
  tipGuidePost,
  unlockGuidePost,
  updateGuidePost,
} from '../network/apiClient'
import { getSessionAccount, getSessionGeneration } from '../network/sessionState'
import type {
  ForumBoard,
  ForumCommentDto,
  ForumPostStatus,
  GuidePermissionsDto,
  GuidePostDetailDto,
  GuidePostSummaryDto,
  GuidePostUpsertPayload,
} from '../network/protocol'
import { resolvePlayerActorId } from '../game/avatarStore'
import { buildGuideChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
import { calculateRealmInfo } from '../game/combatConstants'
import { useDocumentVisible } from '../game/combatVfxStore'
import { formatNumber } from '../game/format'
import { useForumStore } from '../game/forumStore'
import { countUnicodeRunes, formatGuideExcerptPlainText, GUIDE_MAX_PRICE_STONES, type GuideExcerptPlainTextOptions } from '../game/guideMarkup'
import { useGameStore } from '../game/gameStore'
import { findEquipmentInCatalog, findItemInCatalog } from '../game/ids'
import type { CombatEquipmentDefinition, ItemDefinition, WorldMapDefinition } from '../game/types'
import { useSocialStore } from '../game/socialStore'
import { useUiStore } from '../uiStore'
import { getT, useT } from '../i18n'
import { CharacterAvatar } from './CharacterAvatar'
import { ConfirmDialog } from './ConfirmDialog'
import { ForumPostEditorModal } from './ForumPostEditorModal'
import { clearGuideLocalDraft, getForumApiErrorCodeMap, GUIDE_API_ERROR_CODE_MAP, GuideEditorModal } from './GuideEditorModal'
import { GuideRichContent } from './GuideRichContent'
import { Icon } from './Icon'
import { ItemIcon } from './ItemDisplay'
import { LeaderboardRankBadge } from './LeaderboardGlyph'
import { Modal } from './Modal'
import { RealmBadge } from './RealmBadge'

const TIP_PRESETS: readonly number[] = [10, 50, 100, 520, 1000]
const MERIT_TIP_PRESETS: readonly number[] = [10, 50, 100, 500]
const ACCEPT_TIP_PRESETS: readonly number[] = [0, 10, 50, 100]
const MAX_MERIT_TIP = 10_000
const MAX_COMMENT_RUNES = 300
const FORUM_LIST_PAGE_SIZE = 50

/** 胶囊定位尚未消费时不请求旧视图，进入编辑器后也无需读取被遮盖的列表或详情。 */
export function resolveForumRead(visible: boolean, editing: boolean, focusId: string | null, selectedId: string | null) {
  if (!visible || editing || focusId) return null
  return selectedId ? 'detail' : 'list'
}

/** 热度排序可能把已展示的行推入下一页。按服务端返回行数前进，空页停止，避免反复请求同一偏移。 */
export function nextForumOffset(offset: number, received: number, total: number): number {
  return received ? Math.min(offset + received, total) : total
}

const FORUM_BOARDS: readonly ForumBoard[] = ['guide', 'question', 'bug', 'trade']
const BUG_STATUS_FILTERS: readonly ('all' | 'open' | 'adopted' | 'resolved' | 'fixed')[] = [
  'all',
  'open',
  'adopted',
  'resolved',
  'fixed',
]

export function resolveEffectiveForumFilters(
  board: ForumBoard,
  statusFilter: 'all' | ForumPostStatus,
  tradeSideFilter: 'all' | 'buy' | 'sell',
): {
  status: 'all' | ForumPostStatus
  tradeSide: 'all' | 'buy' | 'sell'
} {
  if (board === 'guide') {
    return { status: 'all', tradeSide: 'all' }
  }
  if (board === 'question') {
    return {
      status: statusFilter === 'open' || statusFilter === 'resolved' ? statusFilter : 'all',
      tradeSide: 'all',
    }
  }
  if (board === 'bug') {
    return {
      status:
        statusFilter === 'open'
        || statusFilter === 'adopted'
        || statusFilter === 'resolved'
        || statusFilter === 'fixed'
          ? statusFilter
          : 'all',
      tradeSide: 'all',
    }
  }
  return {
    status: statusFilter === 'open' || statusFilter === 'closed' ? statusFilter : 'all',
    tradeSide: tradeSideFilter === 'buy' || tradeSideFilter === 'sell' ? tradeSideFilter : 'all',
  }
}

export function resolveBugStatusTag(
  status: ForumPostStatus,
  t: ReturnType<typeof useT>,
): { className: string; label: string } {
  switch (status) {
    case 'adopted':
      return { className: 'is-adopted', label: t('social.forum.badgeAdopted') }
    case 'resolved':
      return { className: 'is-resolved', label: t('social.forum.badgeResolved') }
    case 'fixed':
      return { className: 'is-fixed', label: t('social.forum.badgeFixed') }
    case 'closed':
      return { className: 'is-closed', label: t('social.forum.badgeTradeClosed') }
    default:
      return { className: 'is-bug-open', label: t('social.forum.badgeOpen') }
  }
}

const EMPTY_CATALOG_ITEMS: readonly ItemDefinition[] = []
const EMPTY_CATALOG_EQUIPMENT: readonly CombatEquipmentDefinition[] = []
const EMPTY_CATALOG_MAPS: readonly WorldMapDefinition[] = []

function buildGuideExcerptCatalogOptions(
  items: readonly ItemDefinition[],
  equipment: readonly CombatEquipmentDefinition[],
  maps: readonly WorldMapDefinition[],
): GuideExcerptPlainTextOptions {
  return {
    isEquipmentItem: itemId =>
      (isFabao(itemId) || itemId.startsWith('equipment.')) || Boolean(findEquipmentInCatalog(equipment, itemId)),
    resolveCatalogItemName: itemId =>
      findItemInCatalog(items, itemId)?.name ?? findEquipmentInCatalog(equipment, itemId)?.name,
    resolveCatalogNodeName: nodeId => {
      for (const m of maps) {
        if (m.mapId === nodeId) return m.name
        const found = m.nodes.find(n => n.nodeId === nodeId)
        if (found) return found.name
      }
      return undefined
    },
  }
}

export function formatForumTitleText(
  rawTitle: string | null | undefined,
  t: ReturnType<typeof useT>,
  options?: GuideExcerptPlainTextOptions,
  boardOrCategory?: string | null,
): string {
  const isQuestion = boardOrCategory === 'question'
  if (!rawTitle || !rawTitle.trim()) {
    return isQuestion ? t('social.forum.board.question') : (rawTitle ?? '')
  }
  if (!rawTitle.includes('{{')) return rawTitle
  const formatted = formatGuideExcerptPlainText(rawTitle, t, options)
  if (formatted) return formatted
  return isQuestion ? t('social.forum.board.question') : rawTitle
}

function formatShortTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 单张论坛帖子列表卡片（memo 隔离，高频状态更新不丢列表滚动条） */
const GuidePostCard = memo(function GuidePostCard({
  board,
  item,
  isSelfAuthor,
  onOpenDetail,
  onInspectAuthor,
}: {
  board: ForumBoard
  item: GuidePostSummaryDto
  isSelfAuthor: boolean
  onOpenDetail: (postId: string) => void
  onInspectAuthor: (authorId: string) => void
}): React.JSX.Element {
  const t = useT()
  const needsCatalog = Boolean(
    item.title.includes('{{') || (item.excerpt && item.excerpt.includes('{{')),
  )
  const items = useGameStore(state => (needsCatalog ? state.items : EMPTY_CATALOG_ITEMS))
  const equipment = useGameStore(state => (needsCatalog ? state.equipment : EMPTY_CATALOG_EQUIPMENT))
  const maps = useGameStore(state => (needsCatalog ? state.maps : EMPTY_CATALOG_MAPS))
  const realmInfo = useMemo(() => calculateRealmInfo(0, item.authorRealmLevel), [item.authorRealmLevel, t])
  const status = item.status ?? 'open'
  const isPaid = board === 'guide' && item.unlockPrice > 0
  const commentCount = item.commentCount ?? 0
  const plainOptions = useMemo(
    () => buildGuideExcerptCatalogOptions(items, equipment, maps),
    [equipment, items, maps],
  )
  const titleText = useMemo(
    () =>
      formatForumTitleText(
        item.title,
        t,
        plainOptions,
        board,
      ),
    [board, item, plainOptions, t],
  )
  const excerptText = useMemo(() => {
    if (!item.excerpt) return ''
    return formatGuideExcerptPlainText(item.excerpt, t, plainOptions)
  }, [item.excerpt, plainOptions, t])

  return (
    <article
      className={`guide-card${isPaid && !item.isUnlocked ? ' is-locked' : ''}${item.hasUnreadReplies ? ' is-unread' : ''}`}
      onClick={() => onOpenDetail(item.postId)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenDetail(item.postId)
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div className="guide-card-top">
        <h4 className="guide-card-title">
          {item.hasUnreadReplies && <span className="forum-card-unread-dot" aria-hidden="true" />}
          {titleText}
        </h4>
        <div className="guide-card-badges">
          {item.hasUnreadReplies && (
            <span className="forum-status-tag is-unread">{t('social.forum.badgeUnreadReply')}</span>
          )}
          {board === 'guide' && (
            !isPaid ? (
              <span className="guide-price-tag is-free">{t('social.guide.badgeFree')}</span>
            ) : item.isUnlocked || isSelfAuthor ? (
              <span className="guide-price-tag is-unlocked">
                <ItemIcon itemId="currency.spirit-stone" />
                <span>{formatNumber(item.unlockPrice)} · {t('social.guide.badgeUnlocked')}</span>
              </span>
            ) : (
              <span className="guide-price-tag is-locked">
                <Icon name="lock" size={11} />
                <ItemIcon itemId="currency.spirit-stone" />
                <span>{formatNumber(item.unlockPrice)}</span>
              </span>
            )
          )}
          {board === 'question' && (
            <span className={`forum-status-tag ${status === 'resolved' ? 'is-resolved' : 'is-open'}`}>
              {status === 'resolved' ? t('social.forum.badgeResolved') : t('social.forum.badgeOpen')}
            </span>
          )}
          {board === 'bug' && (() => {
            const bugTag = resolveBugStatusTag(status, t)
            return (
              <span className={`forum-status-tag ${bugTag.className}`}>
                {bugTag.label}
              </span>
            )
          })()}
          {board === 'trade' && (
            <>
              <span className={`forum-status-tag ${item.tradeSide === 'sell' ? 'is-sell' : 'is-buy'}`}>
                {item.tradeSide === 'sell' ? t('social.forum.tradeSell') : t('social.forum.tradeBuy')}
              </span>
              <span className={`forum-status-tag ${status === 'closed' ? 'is-closed' : 'is-open'}`}>
                {status === 'closed' ? t('social.forum.badgeTradeClosed') : t('social.forum.badgeTradeOpen')}
              </span>
            </>
          )}
        </div>
      </div>

      {excerptText ? (
        <p className="guide-card-excerpt">{excerptText}</p>
      ) : isPaid && !item.isUnlocked ? (
        <p className="guide-card-excerpt is-locked-hint">{t('social.guide.lockedNoSummaryHint')}</p>
      ) : null}

      {board === 'question' && status === 'resolved' && item.acceptedResponderName && (
        <div className="forum-card-solved-line">
          <span>{t('social.forum.acceptedByHint', { name: item.acceptedResponderName })}</span>
          {(item.systemMeritGranted ?? 0) > 0 && (
            <span className="forum-merit-chip">
              <ItemIcon itemId="item.gongde-bound" />
              <span>{t('social.forum.systemMeritGrantedBadge', { amount: formatNumber(item.systemMeritGranted ?? 0) })}</span>
            </span>
          )}
          {(item.totalMeritTipped ?? 0) > 0 && (
            <span className="forum-merit-chip is-tradable">
              <ItemIcon itemId="item.gongde" />
              <span>{t('social.forum.meritTippedBadge', { amount: formatNumber(item.totalMeritTipped ?? 0) })}</span>
            </span>
          )}
        </div>
      )}

      <div className="guide-card-bottom">
        <div
          className="guide-author-chip"
          onClick={e => {
            e.stopPropagation()
            onInspectAuthor(item.authorId)
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation()
              e.preventDefault()
              onInspectAuthor(item.authorId)
            }
          }}
          role="button"
          tabIndex={0}
          title={t('social.card.openCardHint')}
        >
          <span className="guide-author-avatar-box">
            <CharacterAvatar
              actorId={resolvePlayerActorId(item.authorAvatar)}
              className="guide-author-avatar"
              name={item.authorName}
              role="player"
            />
          </span>
          <span className="guide-author-name">
            {item.authorZongmenPrefix && <em className="guide-zongmen-prefix">[{item.authorZongmenPrefix}]</em>}
            {item.authorName}
          </span>
          <span className="guide-author-minor">{realmInfo.minorName}</span>
          {item.authorTopRank && (
            <LeaderboardRankBadge badge={item.authorTopRank} variant="guide" />
          )}
        </div>

        <div className="guide-card-stats">
          <span title={t('social.forum.statComments')}>
            {t('social.forum.commentsShort', { count: formatNumber(commentCount) })}
          </span>
          {board === 'guide' && (
            <span title={t('social.guide.statViews')}>
              {t('social.guide.viewsShort', { count: formatNumber(item.viewCount ?? 0) })}
            </span>
          )}
          <span className={item.likedByMe ? 'is-liked' : ''} title={t('social.guide.statLikes')}>
            ♥ {formatNumber(item.likeCount ?? 0)}
          </span>
          {board === 'guide' && (
            <span className="guide-stat-reward" title={t('social.guide.statRewards')}>
              <ItemIcon itemId="currency.spirit-stone" />
              <span>{formatNumber(item.totalRewardStones ?? 0)}</span>
            </span>
          )}
          <span className="guide-card-time">{formatShortTime(item.createdAt)}</span>
        </div>
      </div>
    </article>
  )
})

/**
 * 同道 · 论坛主页面 (GuidePage)
 *
 * 承载四大板块（攻略 / 提问 / Bug / 交易）、分板块准入与共享限额、通用评论流、
 * 提问采纳结帖（系统发 10 绑定功德 + 同两人每日限 1 次 + 流通功德手动打赏）与未读红点即时同步。
 */
export const GuidePage = memo(function GuidePage(): React.JSX.Element | null {
  const selfPlayerId = useGameStore(state => state.playerId)
  // 等首帧角色与登录身份对齐。换号或同角色重登时，编辑器、确认框和付费正文随旧会话一并销毁。
  if (getSessionAccount()?.playerId !== selfPlayerId) return null
  return <ForumSession key={getSessionGeneration()} selfPlayerId={selfPlayerId} />
})

const ForumSession = memo(function ForumSession({ selfPlayerId }: { selfPlayerId: string }): React.JSX.Element {
  const t = useT()
  const visible = useDocumentVisible()
  const requestPlayerCard = useSocialStore(state => state.requestPlayerCard)
  const setActiveTab = useUiStore(state => state.setActiveTab)
  const guideFocusPostId = useUiStore(state => state.guideFocusPostId)
  const setGuideFocusPostId = useUiStore(state => state.setGuideFocusPostId)
  const unreadQuestionCount = useForumStore(state => state.unreadQuestionCount)

  const [board, setBoard] = useState<ForumBoard>('guide')
  const [sort, setSort] = useState<'hot' | 'reward'>('hot')
  const [statusFilter, setStatusFilter] = useState<'all' | ForumPostStatus>('all')
  const [tradeSideFilter, setTradeSideFilter] = useState<'all' | 'buy' | 'sell'>('all')
  const [mineOnly, setMineOnly] = useState(false)
  const [items, setItems] = useState<GuidePostSummaryDto[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [permissions, setPermissions] = useState<GuidePermissionsDto | null>(null)
  const [nextOffset, setNextOffset] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [detailRefreshTick, setDetailRefreshTick] = useState(0)
  const mountedRef = useRef(true)
  const listQuerySeqRef = useRef(0)
  const loadMoreAbortRef = useRef<AbortController | null>(null)
  const boardRef = useRef<ForumBoard>(board)
  boardRef.current = board
  const listQuery = useMemo(() => ({
    board, sort: board === 'guide' ? sort : 'latest' as const, mineOnly, refreshTick,
    ...resolveEffectiveForumFilters(board, statusFilter, tradeSideFilter),
  }), [board, sort, mineOnly, refreshTick, statusFilter, tradeSideFilter])
  const [loadedQuery, setLoadedQuery] = useState<typeof listQuery | null>(null)
  const loading = loadedQuery !== listQuery

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadMoreAbortRef.current?.abort()
      loadMoreAbortRef.current = null
    }
  }, [])

  const [selectedPostId, setSelectedPostId] = useState<string | null>(null)
  const selectedPostIdRef = useRef<string | null>(null)
  selectedPostIdRef.current = selectedPostId
  const prevSelectedPostIdRef = useRef<string | null>(null)
  const [post, setDetail] = useState<GuidePostDetailDto | null>(null)
  const detail = post?.postId === selectedPostId ? post : null
  const loadedDetailRef = useRef<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const [guideEditorOpen, setGuideEditorOpen] = useState(false)
  const [simpleEditorOpen, setSimpleEditorOpen] = useState(false)
  const [editingPost, setEditingPost] = useState<GuidePostDetailDto | null>(null)
  const [editorSubmitting, setEditorSubmitting] = useState(false)
  const reading = resolveForumRead(visible, guideEditorOpen || simpleEditorOpen, guideFocusPostId, selectedPostId)
  const listVisible = reading === 'list'

  const [unlockConfirmOpen, setUnlockConfirmOpen] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [liking, setLiking] = useState(false)
  const [togglingTrade, setTogglingTrade] = useState(false)

  const [tipInput, setTipInput] = useState('50')
  const [pendingTipAmount, setPendingTipAmount] = useState<number | null>(null)
  const [tipping, setTipping] = useState(false)

  // 评论区状态
  const [commentInput, setCommentInput] = useState('')
  const [commentSubmitting, setCommentSubmitting] = useState(false)
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null)

  // 提问采纳 & 流通功德打赏弹窗状态
  const [acceptTarget, setAcceptTarget] = useState<ForumCommentDto | null>(null)
  const [acceptTipInput, setAcceptTipInput] = useState('0')
  const [accepting, setAccepting] = useState(false)
  const [meritTipTarget, setMeritTipTarget] = useState<ForumCommentDto | null>(null)
  const [meritTipInput, setMeritTipInput] = useState('10')
  const [tippingMerit, setTippingMerit] = useState(false)

  const needSpiritStones = selectedPostId !== null && (detail?.board ?? board) === 'guide'
  const needTradableMerit = acceptTarget !== null || meritTipTarget !== null
  const detailHasMarkupTitle = Boolean(detail?.title && detail.title.includes('{{'))
  const detailCatalogItems = useGameStore(state => (detailHasMarkupTitle ? state.items : EMPTY_CATALOG_ITEMS))
  const detailCatalogEquipment = useGameStore(state => (detailHasMarkupTitle ? state.equipment : EMPTY_CATALOG_EQUIPMENT))
  const detailCatalogMaps = useGameStore(state => (detailHasMarkupTitle ? state.maps : EMPTY_CATALOG_MAPS))
  const detailTitleText = useMemo(() => {
    if (!detail) return ''
    return formatForumTitleText(
      detail.title,
      t,
      detailHasMarkupTitle
        ? buildGuideExcerptCatalogOptions(detailCatalogItems, detailCatalogEquipment, detailCatalogMaps)
        : undefined,
      (detail as { category?: string | null }).category ?? detail.board ?? board,
    )
  }, [board, detail, detailCatalogEquipment, detailCatalogItems, detailCatalogMaps, detailHasMarkupTitle, t])
  const mySpiritStones = useGameStore(state =>
    needSpiritStones
      ? Math.floor(state.inventory.find(entry => entry.itemId === 'currency.spirit-stone' && !entry.variant)?.amount ?? 0)
      : 0,
  )
  const myTradableMerit = useGameStore(state =>
    needTradableMerit
      ? Math.floor(state.inventory.find(entry => entry.itemId === 'item.gongde' && !entry.variant)?.amount ?? 0)
      : 0,
  )

  const handleSelectBoard = useCallback((nextBoard: ForumBoard) => {
    setBoard(nextBoard)
    setSelectedPostId(null)
    setDetail(null)
    setStatusFilter('all')
    setTradeSideFilter('all')
    setMineOnly(false)
  }, [])

  // 直达详情不拉被遮住的列表。详情内的多次变动只在返回时合并刷新一次。
  useEffect(() => {
    loadMoreAbortRef.current?.abort()
    loadMoreAbortRef.current = null
    setLoadingMore(false)
    const querySeq = ++listQuerySeqRef.current
    if (!listVisible || !loading) return
    const controller = new AbortController()
    const sessionGen = getSessionGeneration()
    const summaryRead = useForumStore.getState().beginSummaryRead()
    setLoadError(null)

    const fallbackKey = listQuery.board === 'guide' ? 'social.guide.loadFailed' : 'social.forum.loadFailed'
    fetchGuideList(
      listQuery.sort,
      listQuery.mineOnly,
      FORUM_LIST_PAGE_SIZE,
      0,
      controller.signal,
      listQuery.board,
      listQuery.status,
      listQuery.tradeSide,
    )
      .then(res => {
        if (
          controller.signal.aborted
          || !mountedRef.current
          || querySeq !== listQuerySeqRef.current
          || sessionGen !== getSessionGeneration()
        ) {
          return
        }
        setItems(res.items)
        setNextOffset(nextForumOffset(0, res.items.length, res.totalCount))
        setTotalCount(res.totalCount)
        setPermissions(res.permissions)
        if (typeof res.permissions.unreadQuestionCount === 'number') {
          useForumStore.getState().applySummary({ unreadQuestionCount: res.permissions.unreadQuestionCount }, summaryRead)
        }
        setLoadedQuery(listQuery)
      })
      .catch(err => {
        if (
          controller.signal.aborted
          || !mountedRef.current
          || querySeq !== listQuerySeqRef.current
          || sessionGen !== getSessionGeneration()
        ) {
          return
        }
        setLoadError(resolveApiErrorMessage(err, getForumApiErrorCodeMap(listQuery.board), fallbackKey, getT()))
        setLoadedQuery(listQuery)
      })

    return () => controller.abort()
  }, [listQuery, listVisible, loading])

  const handleLoadMore = useCallback(async () => {
    if (!listVisible || loading || loadMoreAbortRef.current || nextOffset >= totalCount) return
    const controller = new AbortController()
    loadMoreAbortRef.current = controller
    const querySeq = listQuerySeqRef.current
    const sessionGen = getSessionGeneration()
    const summaryRead = useForumStore.getState().beginSummaryRead()
    const fallbackKey = listQuery.board === 'guide' ? 'social.guide.loadFailed' : 'social.forum.loadFailed'
    setLoadingMore(true)
    try {
      const res = await fetchGuideList(
        listQuery.sort,
        listQuery.mineOnly,
        FORUM_LIST_PAGE_SIZE,
        nextOffset,
        controller.signal,
        listQuery.board,
        listQuery.status,
        listQuery.tradeSide,
      )
      if (controller.signal.aborted || !mountedRef.current || querySeq !== listQuerySeqRef.current || sessionGen !== getSessionGeneration()) {
        return
      }
      setTotalCount(res.totalCount)
      setNextOffset(nextForumOffset(nextOffset, res.items.length, res.totalCount))
      setPermissions(res.permissions)
      if (typeof res.permissions.unreadQuestionCount === 'number') {
        useForumStore.getState().applySummary({ unreadQuestionCount: res.permissions.unreadQuestionCount }, summaryRead)
      }
      setItems(prev => {
        const existingIds = new Set(prev.map(p => p.postId))
        const appended = res.items.filter(p => !existingIds.has(p.postId))
        return appended.length > 0 ? [...prev, ...appended] : prev
      })
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current || querySeq !== listQuerySeqRef.current || sessionGen !== getSessionGeneration()) {
        return
      }
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap(listQuery.board), fallbackKey, getT()))
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null
      }
      if (!controller.signal.aborted && mountedRef.current && querySeq === listQuerySeqRef.current && sessionGen === getSessionGeneration()) {
        setLoadingMore(false)
      }
    }
  }, [listQuery, listVisible, loading, nextOffset, totalCount])

  // 拉取选中帖子详情（含评论流；提问帖主打开时服务端自动清红点）
  useEffect(() => {
    if (prevSelectedPostIdRef.current !== selectedPostId) {
      prevSelectedPostIdRef.current = selectedPostId
      if (loadedDetailRef.current !== selectedPostId) {
        loadedDetailRef.current = null
        setDetail(null)
      }
      setDetailLoading(false)
      setDetailError(null)
      setCommentInput('')
      setUnlockConfirmOpen(false)
      setDeleteConfirmOpen(false)
      setPendingTipAmount(null)
      setAcceptTarget(null)
      setAcceptTipInput('0')
      setMeritTipTarget(null)
      setMeritTipInput('10')
    }
    if (!selectedPostId || reading !== 'detail' || loadedDetailRef.current === selectedPostId) return
    const controller = new AbortController()
    const sessionGen = getSessionGeneration()
    const targetId = selectedPostId
    const requestBoard = boardRef.current
    const summaryRead = useForumStore.getState().beginSummaryRead()
    const fallbackKey = requestBoard === 'guide' ? 'social.guide.loadFailed' : 'social.forum.loadFailed'
    setDetailLoading(true)
    setDetailError(null)

    fetchGuideDetail(targetId, controller.signal)
      .then(dto => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          sessionGen !== getSessionGeneration() ||
          selectedPostIdRef.current !== targetId
        ) {
          return
        }
        if (dto.board && dto.board !== boardRef.current) {
          setBoard(dto.board)
          setStatusFilter('all')
          setTradeSideFilter('all')
        }
        loadedDetailRef.current = targetId
        setDetail(dto)
        setDetailLoading(false)
        if (dto.forumSummary) {
          useForumStore.getState().applySummary(dto.forumSummary, summaryRead)
        }
        setItems(prev => prev.map(p => (p.postId === dto.postId
          ? {
              ...p,
              viewCount: dto.viewCount,
              likeCount: dto.likeCount,
              totalRewardStones: dto.totalRewardStones,
              isUnlocked: !dto.locked,
              likedByMe: dto.likedByMe,
              commentCount: dto.commentCount ?? p.commentCount,
              status: dto.status ?? p.status,
              hasUnreadReplies: false,
            }
          : p)))
      })
      .catch(err => {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          sessionGen !== getSessionGeneration() ||
          selectedPostIdRef.current !== targetId
        ) {
          return
        }
        setDetailError(resolveApiErrorMessage(err, getForumApiErrorCodeMap(requestBoard), fallbackKey, getT()))
        setDetailLoading(false)
      })

    return () => controller.abort()
  }, [selectedPostId, detailRefreshTick, reading])

  // 响应外部（如传音攻略胶囊）直达指定攻略详情
  useEffect(() => {
    if (!guideFocusPostId) return
    setBoard('guide')
    setStatusFilter('all')
    setTradeSideFilter('all')
    setSelectedPostId(guideFocusPostId)
    setGuideFocusPostId(null)
  }, [guideFocusPostId, setGuideFocusPostId])

  const handleShareGuide = useCallback((post: Pick<GuidePostDetailDto, 'postId' | 'title' | 'unlockPrice'>) => {
    shareToChat(buildGuideChatMarkup({
      postId: post.postId,
      title: post.title,
      unlockPrice: post.unlockPrice,
    }))
  }, [])

  const handleOpenCreate = useCallback(() => {
    setEditingPost(null)
    if (board === 'guide') {
      setGuideEditorOpen(true)
    } else {
      setSimpleEditorOpen(true)
    }
  }, [board])

  const handleOpenEdit = useCallback(() => {
    if (!detail) return
    setEditingPost(detail)
    if ((detail.board ?? 'guide') === 'guide') {
      setGuideEditorOpen(true)
    } else {
      setSimpleEditorOpen(true)
    }
  }, [detail])

  const handleEditorSubmit = useCallback(async (
    payload: GuidePostUpsertPayload,
    options?: { shareAfterSave?: boolean },
  ) => {
    const sessionGen = getSessionGeneration()
    setEditorSubmitting(true)
    try {
      let savedPost: GuidePostDetailDto
      if (editingPost) {
        const targetPostId = editingPost.postId
        savedPost = await updateGuidePost(targetPostId, payload)
        if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
        setDetail(prev => (prev?.postId === targetPostId ? savedPost : prev))
        const targetBoard = savedPost.board ?? editingPost.board ?? 'guide'
        useGameStore.getState().setNotice(
          targetBoard === 'guide' ? t('social.guide.noticeUpdated') : t('social.forum.noticePostUpdated'),
        )
      } else {
        savedPost = await createGuidePost(payload)
        if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
        const targetBoard = savedPost.board ?? payload.board ?? 'guide'
        if (targetBoard === 'guide') {
          clearGuideLocalDraft(selfPlayerId)
        }
        // 创建事务已登记作者自阅，直接显示服务端规范化后的完整回执，避免重复拉取长文。
        loadedDetailRef.current = savedPost.postId
        setSelectedPostId(savedPost.postId)
        setDetail(savedPost)
        useGameStore.getState().setNotice(
          targetBoard === 'guide' ? t('social.guide.noticePublished') : t('social.forum.noticePostPublished'),
        )
      }
      setGuideEditorOpen(false)
      setSimpleEditorOpen(false)
      setEditingPost(null)
      setRefreshTick(n => n + 1)
      if (options?.shareAfterSave) {
        window.requestAnimationFrame(() => {
          if (mountedRef.current && sessionGen === getSessionGeneration()) {
            handleShareGuide(savedPost)
          }
        })
      }
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setEditorSubmitting(false)
    }
  }, [editingPost, handleShareGuide, selfPlayerId, t])

  const handleToggleLike = useCallback(async () => {
    if (!detail || liking) return
    const targetPostId = detail.postId
    const targetBoard = detail.board ?? 'guide'
    const sessionGen = getSessionGeneration()
    setLiking(true)
    try {
      const res = await setGuidePostLike(targetPostId, !detail.likedByMe)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setDetail(prev => (prev?.postId === targetPostId
        ? { ...prev, likedByMe: res.liked, likeCount: res.likeCount }
        : prev))
      setItems(prev => prev.map(p => (p.postId === res.postId
        ? { ...p, likedByMe: res.liked, likeCount: res.likeCount }
        : p)))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap(targetBoard), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setLiking(false)
    }
  }, [detail, liking, t])

  const handleConfirmUnlock = useCallback(async () => {
    if (!detail || unlocking) return
    const targetPostId = detail.postId
    const targetPrice = detail.unlockPrice
    const sessionGen = getSessionGeneration()
    setUnlocking(true)
    try {
      const unlocked = await unlockGuidePost(targetPostId, targetPrice)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) setUnlockConfirmOpen(false)
      setDetail(prev => (prev?.postId === targetPostId ? unlocked : prev))
      setItems(prev => prev.map(p => (p.postId === unlocked.postId
        ? {
            ...p,
            isUnlocked: true,
            viewCount: unlocked.viewCount,
            totalRewardStones: unlocked.totalRewardStones,
          }
        : p)))
      useGameStore.getState().setNotice(t('social.guide.noticeUnlocked'))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) {
        setUnlockConfirmOpen(false)
        loadedDetailRef.current = null
        setDetailRefreshTick(n => n + 1)
      }
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, GUIDE_API_ERROR_CODE_MAP, 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setUnlocking(false)
    }
  }, [detail, t, unlocking])

  const handleRequestTip = useCallback(() => {
    const parsed = Number(tipInput)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > GUIDE_MAX_PRICE_STONES) {
      useGameStore.getState().setNotice(t('social.guide.errorTipRange', { max: GUIDE_MAX_PRICE_STONES }))
      return
    }
    const liveSpiritStones = Math.floor(
      useGameStore.getState().inventory.find(entry => entry.itemId === 'currency.spirit-stone' && !entry.variant)?.amount ?? 0,
    )
    if (liveSpiritStones < parsed) {
      useGameStore.getState().setNotice(t('social.guide.insufficientStones'))
      return
    }
    setPendingTipAmount(parsed)
  }, [t, tipInput])

  const handleConfirmTip = useCallback(async () => {
    if (!detail || pendingTipAmount === null || tipping) return
    const sessionGen = getSessionGeneration()
    setTipping(true)
    try {
      const res = await tipGuidePost(detail.postId, pendingTipAmount)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === detail.postId) setPendingTipAmount(null)
      setDetail(prev => (prev && prev.postId === res.postId
        ? {
            ...prev,
            myTippedStones: res.myTippedStones,
            tipperCount: res.tipperCount,
            totalRewardStones: res.totalRewardStones,
          }
        : prev))
      setItems(prev => prev.map(p => (p.postId === res.postId
        ? { ...p, totalRewardStones: res.totalRewardStones }
        : p)))
      useGameStore.getState().setNotice(t('social.guide.noticeTipped', { amount: res.paidStones }))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === detail.postId) setPendingTipAmount(null)
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, GUIDE_API_ERROR_CODE_MAP, 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setTipping(false)
    }
  }, [detail, pendingTipAmount, t, tipping])

  const handleConfirmDelete = useCallback(async () => {
    if (!detail || deleting) return
    const targetPostId = detail.postId
    const targetBoard = detail.board ?? 'guide'
    const sessionGen = getSessionGeneration()
    setDeleting(true)
    try {
      await deleteGuidePost(targetPostId)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) setDeleteConfirmOpen(false)
      setSelectedPostId(prev => (prev === targetPostId ? null : prev))
      setDetail(prev => (prev?.postId === targetPostId ? null : prev))
      if (boardRef.current === targetBoard) setRefreshTick(n => n + 1)
      useGameStore.getState().setNotice(
        targetBoard === 'guide' ? t('social.guide.noticeDeleted') : t('social.forum.noticePostDeleted'),
      )
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) setDeleteConfirmOpen(false)
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap(targetBoard), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setDeleting(false)
    }
  }, [deleting, detail, t])

  const handleSubmitComment = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail || commentSubmitting) return
    const trimmed = commentInput.trim()
    const len = countUnicodeRunes(trimmed)
    if (len < 1 || len > MAX_COMMENT_RUNES) {
      useGameStore.getState().setNotice(t('social.forum.commentErrorLength', { max: MAX_COMMENT_RUNES }))
      return
    }
    const targetPostId = detail.postId
    const targetBoard = detail.board ?? 'guide'
    const sessionGen = getSessionGeneration()
    setCommentSubmitting(true)
    try {
      const created = await createForumComment(targetPostId, trimmed)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) {
        setCommentInput('')
      }
      setDetail(prev => (prev?.postId === targetPostId
        ? {
            ...prev,
            commentCount: (prev.commentCount ?? 0) + 1,
            comments: [...(prev.comments ?? []), created],
          }
        : prev))
      setItems(prev => prev.map(p => (p.postId === targetPostId
        ? { ...p, commentCount: (p.commentCount ?? 0) + 1 }
        : p)))
      useGameStore.getState().setNotice(t('social.forum.commentPostedNotice'))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap(targetBoard), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setCommentSubmitting(false)
    }
  }, [commentInput, commentSubmitting, detail, t])

  const handleDeleteComment = useCallback(async (commentId: string) => {
    if (!detail || deletingCommentId) return
    const targetPostId = detail.postId
    const targetBoard = detail.board ?? 'guide'
    const sessionGen = getSessionGeneration()
    setDeletingCommentId(commentId)
    try {
      await deleteForumComment(targetPostId, commentId)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setDetail(prev => (prev?.postId === targetPostId
        ? {
            ...prev,
            commentCount: Math.max(0, (prev.commentCount ?? 1) - 1),
            comments: (prev.comments ?? []).filter(c => c.commentId !== commentId),
          }
        : prev))
      setItems(prev => prev.map(p => (p.postId === targetPostId
        ? { ...p, commentCount: Math.max(0, (p.commentCount ?? 1) - 1) }
        : p)))
      useGameStore.getState().setNotice(t('social.forum.commentDeletedNotice'))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap(targetBoard), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setDeletingCommentId(null)
    }
  }, [deletingCommentId, detail, t])

  const handleConfirmAccept = useCallback(async () => {
    if (!detail || !acceptTarget || accepting) return
    const parsedTip = acceptTipInput.trim() === '' ? 0 : Number(acceptTipInput)
    if (!Number.isFinite(parsedTip) || !Number.isInteger(parsedTip) || parsedTip < 0 || parsedTip > MAX_MERIT_TIP) {
      useGameStore.getState().setNotice(t('social.forum.errorMeritRange', { max: MAX_MERIT_TIP }))
      return
    }
    const liveTradableMerit = Math.floor(
      useGameStore.getState().inventory.find(entry => entry.itemId === 'item.gongde' && !entry.variant)?.amount ?? 0,
    )
    if (parsedTip > 0 && liveTradableMerit < parsedTip) {
      useGameStore.getState().setNotice(t('social.forum.insufficientTradableMerit'))
      return
    }
    const targetPostId = detail.postId
    const targetCommentId = acceptTarget.commentId
    const sessionGen = getSessionGeneration()
    setAccepting(true)
    try {
      const summaryRead = useForumStore.getState().beginSummaryRead()
      const res = await acceptQuestionComment(targetPostId, targetCommentId, parsedTip)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) {
        setAcceptTarget(null)
        setAcceptTipInput('0')
      }
      setDetail(prev => (prev?.postId === targetPostId ? res.detail : prev))
      if (res.detail.forumSummary) {
        useForumStore.getState().applySummary(res.detail.forumSummary, summaryRead)
      }
      if (boardRef.current === 'question') setRefreshTick(n => n + 1)
      let msg = res.pairCooldownHit
        ? t('social.forum.noticeAcceptedCooldown')
        : t('social.forum.noticeAcceptedWithReward', { merit: formatNumber(res.systemMeritGranted) })
      if (res.tipPaidMerit > 0) {
        msg += t('social.forum.noticeAcceptedWithTip', { tip: formatNumber(res.tipPaidMerit) })
      }
      useGameStore.getState().setNotice(msg)
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap('question'), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setAccepting(false)
    }
  }, [acceptTarget, acceptTipInput, accepting, detail, t])

  const handleConfirmTipMerit = useCallback(async () => {
    if (!detail || !meritTipTarget || tippingMerit) return
    const parsed = Number(meritTipInput)
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > MAX_MERIT_TIP) {
      useGameStore.getState().setNotice(t('social.forum.errorMeritRange', { max: MAX_MERIT_TIP }))
      return
    }
    const liveTradableMerit = Math.floor(
      useGameStore.getState().inventory.find(entry => entry.itemId === 'item.gongde' && !entry.variant)?.amount ?? 0,
    )
    if (liveTradableMerit < parsed) {
      useGameStore.getState().setNotice(t('social.forum.insufficientTradableMerit'))
      return
    }
    const targetPostId = detail.postId
    const targetCommentId = meritTipTarget.commentId
    const sessionGen = getSessionGeneration()
    setTippingMerit(true)
    try {
      const res = await tipForumCommentMerit(targetPostId, targetCommentId, parsed)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      if (selectedPostIdRef.current === targetPostId) {
        setMeritTipTarget(null)
        setMeritTipInput('10')
      }
      setDetail(prev => (prev?.postId === targetPostId
        ? {
            ...prev,
            totalMeritTipped: res.postTotalMeritTipped,
            comments: (prev.comments ?? []).map(c => (c.commentId === res.commentId
              ? { ...c, meritTippedTotal: res.commentMeritTippedTotal }
              : c)),
          }
        : prev))
      setItems(prev => prev.map(p => (p.postId === targetPostId
        ? { ...p, totalMeritTipped: res.postTotalMeritTipped }
        : p)))
      useGameStore.getState().setNotice(t('social.forum.noticeMeritTipped', {
        amount: formatNumber(res.paidMerit),
        net: formatNumber(res.recipientReceivedMerit),
      }))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap('question'), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setTippingMerit(false)
    }
  }, [detail, meritTipInput, meritTipTarget, t, tippingMerit])

  const handleToggleTradeClosed = useCallback(async () => {
    if (!detail || togglingTrade) return
    const targetPostId = detail.postId
    const nextClosed = (detail.status ?? 'open') !== 'closed'
    const sessionGen = getSessionGeneration()
    setTogglingTrade(true)
    try {
      const updated = await setTradePostStatus(targetPostId, nextClosed)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setDetail(prev => (prev?.postId === targetPostId ? updated : prev))
      setItems(prev => prev.map(p => (p.postId === targetPostId ? { ...p, status: updated.status } : p)))
      if (boardRef.current === 'trade') setRefreshTick(n => n + 1)
      useGameStore.getState().setNotice(nextClosed ? t('social.forum.noticeTradeClosed') : t('social.forum.noticeTradeReopened'))
    } catch (err) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      useGameStore.getState().setNotice(resolveApiErrorMessage(err, getForumApiErrorCodeMap('trade'), 'social.guide.actionFailed', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setTogglingTrade(false)
    }
  }, [detail, t, togglingTrade])

  const detailRealmInfo = useMemo(
    () => (detail ? calculateRealmInfo(0, detail.authorRealmLevel) : null),
    [detail, t],
  )

  const myTopBadge = permissions?.topRank ?? null
  const isDetailMine = detail !== null && selfPlayerId !== null && detail.authorId === selfPlayerId
  const detailBoard: ForumBoard = detail?.board ?? 'guide'
  const detailStatus = detail?.status ?? 'open'
  const canEditDetail = isDetailMine && !(detailBoard === 'question' && detailStatus === 'resolved')
  const canCommentOnDetail = detail !== null
    && !detail.locked
    && !(detailBoard === 'question' && detailStatus !== 'open')
    && !(detailBoard === 'trade' && detailStatus === 'closed')

  const generalDailyLimit = permissions?.generalDailyLimit ?? 10
  const generalTodayCount = permissions?.generalTodayPublishedCount ?? 0
  const generalWeeklyLimit = permissions?.generalWeeklyLimit ?? 30
  const generalWeekCount = permissions?.generalWeekPublishedCount ?? 0
  const canCreateGeneral = permissions?.canCreateGeneral ?? false

  const commentRuneCount = useMemo(() => countUnicodeRunes(commentInput.trim()), [commentInput])

  return (
    <div className="guide-page">
      {/* 顶部四板块导航条：攻略 / 提问（红点）/ Bug / 交易 */}
      <div aria-label={t('social.forum.boardsAria')} className="forum-board-bar" role="tablist">
        {FORUM_BOARDS.map(b => (
          <button
            aria-selected={board === b}
            className={`forum-board-tab${board === b ? ' active' : ''}`}
            key={b}
            onClick={() => handleSelectBoard(b)}
            role="tab"
            type="button"
          >
            <span>{t(`social.forum.board.${b}`)}</span>
            {b === 'question' && unreadQuestionCount > 0 && (
              <span className="forum-board-badge" title={t('social.forum.unreadTooltip')}>
                {unreadQuestionCount > 99 ? '99+' : unreadQuestionCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* 列表视图 */}
      {selectedPostId === null ? (
        <>
          <div className="guide-toolbar-card">
            <div className="guide-toolbar-left">
              {board === 'guide' && (
                <div aria-label={t('social.guide.sortAria')} className="insight-sub-tabs" role="tablist">
                  <button
                    aria-selected={sort === 'hot'}
                    className={`insight-sub-tab-btn${sort === 'hot' ? ' active' : ''}`}
                    onClick={() => setSort('hot')}
                    role="tab"
                    type="button"
                  >
                    {t('social.guide.sortHot')}
                  </button>
                  <button
                    aria-selected={sort === 'reward'}
                    className={`insight-sub-tab-btn${sort === 'reward' ? ' active' : ''}`}
                    onClick={() => setSort('reward')}
                    role="tab"
                    type="button"
                  >
                    {t('social.guide.sortReward')}
                  </button>
                </div>
              )}

              {board === 'question' && (
                <div className="insight-sub-tabs" role="tablist">
                  <button
                    aria-selected={statusFilter === 'all'}
                    className={`insight-sub-tab-btn${statusFilter === 'all' ? ' active' : ''}`}
                    onClick={() => setStatusFilter('all')}
                    role="tab"
                    type="button"
                  >
                    {t('social.forum.filterStatusAll')}
                  </button>
                  <button
                    aria-selected={statusFilter === 'open'}
                    className={`insight-sub-tab-btn${statusFilter === 'open' ? ' active' : ''}`}
                    onClick={() => setStatusFilter('open')}
                    role="tab"
                    type="button"
                  >
                    {t('social.forum.filterOpen')}
                  </button>
                  <button
                    aria-selected={statusFilter === 'resolved'}
                    className={`insight-sub-tab-btn${statusFilter === 'resolved' ? ' active' : ''}`}
                    onClick={() => setStatusFilter('resolved')}
                    role="tab"
                    type="button"
                  >
                    {t('social.forum.filterResolved')}
                  </button>
                </div>
              )}

              {board === 'bug' && (
                <div className="insight-sub-tabs" role="tablist">
                  {BUG_STATUS_FILTERS.map(filterKey => {
                    const labelKey = filterKey === 'all'
                      ? 'social.forum.filterBugAll'
                      : filterKey === 'open'
                        ? 'social.forum.filterOpen'
                        : filterKey === 'adopted'
                          ? 'social.forum.filterAdopted'
                          : filterKey === 'resolved'
                            ? 'social.forum.filterResolved'
                            : 'social.forum.filterFixed'
                    return (
                      <button
                        aria-selected={statusFilter === filterKey}
                        className={`insight-sub-tab-btn${statusFilter === filterKey ? ' active' : ''}`}
                        key={filterKey}
                        onClick={() => setStatusFilter(filterKey)}
                        role="tab"
                        type="button"
                      >
                        {t(labelKey)}
                      </button>
                    )
                  })}
                </div>
              )}

              {board === 'trade' && (
                <>
                  <div className="insight-sub-tabs" role="tablist">
                    <button
                      aria-selected={tradeSideFilter === 'all'}
                      className={`insight-sub-tab-btn${tradeSideFilter === 'all' ? ' active' : ''}`}
                      onClick={() => setTradeSideFilter('all')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.filterTradeAll')}
                    </button>
                    <button
                      aria-selected={tradeSideFilter === 'buy'}
                      className={`insight-sub-tab-btn${tradeSideFilter === 'buy' ? ' active' : ''}`}
                      onClick={() => setTradeSideFilter('buy')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.tradeBuy')}
                    </button>
                    <button
                      aria-selected={tradeSideFilter === 'sell'}
                      className={`insight-sub-tab-btn${tradeSideFilter === 'sell' ? ' active' : ''}`}
                      onClick={() => setTradeSideFilter('sell')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.tradeSell')}
                    </button>
                  </div>
                  <div className="insight-sub-tabs" role="tablist">
                    <button
                      aria-selected={statusFilter === 'all'}
                      className={`insight-sub-tab-btn${statusFilter === 'all' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('all')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.filterStatusAll')}
                    </button>
                    <button
                      aria-selected={statusFilter === 'open'}
                      className={`insight-sub-tab-btn${statusFilter === 'open' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('open')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.filterTradeOpen')}
                    </button>
                    <button
                      aria-selected={statusFilter === 'closed'}
                      className={`insight-sub-tab-btn${statusFilter === 'closed' ? ' active' : ''}`}
                      onClick={() => setStatusFilter('closed')}
                      role="tab"
                      type="button"
                    >
                      {t('social.forum.filterTradeClosed')}
                    </button>
                  </div>
                </>
              )}

              <div className="insight-sub-tabs">
                <button
                  className={`insight-sub-tab-btn${!mineOnly ? ' active' : ''}`}
                  onClick={() => setMineOnly(false)}
                  type="button"
                >
                  {t('social.forum.filterTradeAll')}
                </button>
                <button
                  className={`insight-sub-tab-btn${mineOnly ? ' active' : ''}`}
                  onClick={() => setMineOnly(true)}
                  type="button"
                >
                  {t('social.guide.filterMine')}
                </button>
              </div>
            </div>

            <div className="guide-toolbar-right">
              {board === 'guide' && myTopBadge && (
                <LeaderboardRankBadge badge={myTopBadge} variant="guide" />
              )}
              {board !== 'guide' && permissions && !permissions.isBot && (
                <span className="forum-quota-chip">
                  {t('social.forum.quotaChip', {
                    today: generalTodayCount,
                    dailyLimit: generalDailyLimit,
                    week: generalWeekCount,
                    weeklyLimit: generalWeeklyLimit,
                  })}
                </span>
              )}
              <button
                className="inline-modify-btn"
                onClick={() => setRefreshTick(n => n + 1)}
                type="button"
              >
                {t('social.zongmen.refresh')}
              </button>
              {board === 'guide' ? (
                permissions?.canCreate ? (
                  <button className="primary-btn guide-write-btn" onClick={handleOpenCreate} type="button">
                    {t('social.guide.writeBtn')}
                  </button>
                ) : permissions?.isRanked ? (
                  <button className="inline-modify-btn" disabled type="button">
                    {t('social.guide.dailyUsedBtn', {
                      used: permissions.todayPublishedCount,
                      limit: permissions.dailyLimit,
                    })}
                  </button>
                ) : (
                  <button
                    className="inline-modify-btn guide-go-leaderboard-btn"
                    onClick={() => setActiveTab('leaderboard')}
                    title={t('social.guide.rankRuleHint')}
                    type="button"
                  >
                    <Icon name="leaderboard" size={13} />
                    <span>{t('social.guide.needRankBtn')}</span>
                  </button>
                )
              ) : canCreateGeneral ? (
                <button className="primary-btn guide-write-btn" onClick={handleOpenCreate} type="button">
                  {t(`social.forum.writeBtn.${board}`)}
                </button>
              ) : (
                <button className="inline-modify-btn" disabled type="button">
                  {t('social.forum.quotaExhaustedBtn')}
                </button>
              )}
            </div>
          </div>

          {board === 'guide' && permissions && !permissions.isRanked && (
            <p className="guide-permission-banner">{t('social.guide.rankRuleHint')}</p>
          )}
          {board === 'trade' && (
            <p className="guide-permission-banner">{t('social.forum.tradeRuleHint')}</p>
          )}

          {loading ? (
            <div className="party-card">
              <p className="party-card-desc">
                {board === 'guide' ? t('social.guide.loading') : t('social.forum.loading')}
              </p>
            </div>
          ) : loadError ? (
            <div className="party-card">
              <p className="party-card-desc">{loadError}</p>
              <button className="inline-modify-btn" onClick={() => setRefreshTick(n => n + 1)} type="button">
                {t('app.mail.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="party-card guide-empty-card">
              <p className="party-card-desc">
                {mineOnly
                  ? (board === 'guide' ? t('social.guide.emptyMine') : t('social.forum.emptyMine'))
                  : (board === 'guide' ? t('social.guide.emptyAll') : t(`social.forum.empty.${board}`))}
              </p>
            </div>
          ) : (
            <>
              <div className="guide-list">
                {items.map(item => (
                  <GuidePostCard
                    board={board}
                    isSelfAuthor={selfPlayerId !== null && item.authorId === selfPlayerId}
                    item={item}
                    key={item.postId}
                    onInspectAuthor={requestPlayerCard}
                    onOpenDetail={setSelectedPostId}
                  />
                ))}
              </div>
              {nextOffset < totalCount && (
                <div className="forum-load-more-row">
                  <button
                    className="inline-modify-btn forum-load-more-btn"
                    disabled={loadingMore}
                    onClick={() => { void handleLoadMore() }}
                    type="button"
                  >
                    {loadingMore
                      ? t('social.forum.loadingMore')
                      : t('social.forum.loadMoreBtn', {
                          loaded: formatNumber(items.length),
                          total: formatNumber(totalCount),
                        })}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        /* 帖子详情视图 */
        <div className="guide-detail-shell">
          <div className="guide-detail-topbar">
            <button
              className="inline-modify-btn"
              onClick={() => setSelectedPostId(null)}
              type="button"
            >
              ← {t('social.guide.backToList')}
            </button>

            <div className="guide-detail-topbar-actions">
              {detail && detailBoard === 'guide' && (
                <button
                  className="guide-share-btn"
                  onClick={() => handleShareGuide(detail)}
                  title={t('combat.chat.shareToChat')}
                  type="button"
                >
                  <Icon name="chat" size={13} />
                  <span>{t('combat.chat.shareToChat')}</span>
                </button>
              )}

              {isDetailMine && detail && detailBoard === 'trade' && (
                <button
                  className="inline-modify-btn"
                  disabled={togglingTrade}
                  onClick={() => { void handleToggleTradeClosed() }}
                  type="button"
                >
                  {detailStatus === 'closed' ? t('social.forum.reopenTradeBtn') : t('social.forum.closeTradeBtn')}
                </button>
              )}

              {isDetailMine && detail && (
                <div className="guide-owner-actions">
                  {canEditDetail && (
                    <button className="inline-modify-btn" onClick={handleOpenEdit} type="button">
                      {t('social.guide.editBtn')}
                    </button>
                  )}
                  <button className="danger inline-modify-btn" onClick={() => setDeleteConfirmOpen(true)} type="button">
                    {t('social.guide.deleteBtn')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {detailLoading ? (
            <div className="party-card">
              <p className="party-card-desc">
                {board === 'guide' ? t('social.guide.loading') : t('social.forum.loading')}
              </p>
            </div>
          ) : detailError || !detail ? (
            <div className="party-card">
              <p className="party-card-desc">
                {detailError ?? (board === 'guide' ? t('social.guide.loadFailed') : t('social.forum.loadFailed'))}
              </p>
            </div>
          ) : (
            <article className="guide-detail-card">
              <header className="guide-detail-header">
                <div className="forum-detail-title-row">
                  <h2 className="guide-detail-title">{detailTitleText}</h2>
                  <div className="guide-card-badges">
                    {detailBoard === 'question' && (
                      <span className={`forum-status-tag ${detailStatus === 'resolved' ? 'is-resolved' : 'is-open'}`}>
                        {detailStatus === 'resolved' ? t('social.forum.badgeResolved') : t('social.forum.badgeOpen')}
                      </span>
                    )}
                    {detailBoard === 'bug' && (() => {
                      const bugTag = resolveBugStatusTag(detailStatus, t)
                      return (
                        <span className={`forum-status-tag ${bugTag.className}`}>
                          {bugTag.label}
                        </span>
                      )
                    })()}
                    {detailBoard === 'trade' && (
                      <>
                        <span className={`forum-status-tag ${detail.tradeSide === 'sell' ? 'is-sell' : 'is-buy'}`}>
                          {detail.tradeSide === 'sell' ? t('social.forum.tradeSell') : t('social.forum.tradeBuy')}
                        </span>
                        <span className={`forum-status-tag ${detailStatus === 'closed' ? 'is-closed' : 'is-open'}`}>
                          {detailStatus === 'closed' ? t('social.forum.badgeTradeClosed') : t('social.forum.badgeTradeOpen')}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="guide-detail-author-bar">
                  <div
                    className="guide-author-chip is-interactive"
                    onClick={() => requestPlayerCard(detail.authorId)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        requestPlayerCard(detail.authorId)
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <span className="guide-author-avatar-box guide-author-avatar-box--lg">
                      <CharacterAvatar
                        actorId={resolvePlayerActorId(detail.authorAvatar)}
                        className="guide-author-avatar guide-author-avatar--lg"
                        name={detail.authorName}
                        role="player"
                      />
                    </span>
                    <div className="guide-detail-author-meta">
                      <div className="guide-detail-author-line">
                        {detail.authorZongmenPrefix && (
                          <em className="guide-zongmen-prefix">[{detail.authorZongmenPrefix}]</em>
                        )}
                        <strong>{detail.authorName}</strong>
                        {detail.authorTopRank && (
                          <LeaderboardRankBadge badge={detail.authorTopRank} variant="guide" />
                        )}
                      </div>
                      <span className="guide-detail-timestamps">
                        {t('social.guide.publishedAt', { time: formatShortTime(detail.createdAt) })}
                      </span>
                    </div>
                  </div>
                  {detailRealmInfo && <RealmBadge realmInfo={detailRealmInfo} />}
                </div>
              </header>

              {detailBoard === 'trade' && (
                <p className="guide-permission-banner">{t('social.forum.tradeDisclaimer')}</p>
              )}

              {detailBoard === 'bug' && detailStatus !== 'open' && detail.resolutionNote && (
                <div className="forum-resolution-box">
                  <strong>{t('social.forum.bugResolutionTitle')}</strong>
                  <GuideRichContent body={detail.resolutionNote} className="forum-resolution-rich" />
                </div>
              )}

              {detail.summary && (
                <p className="guide-detail-summary">{detail.summary}</p>
              )}

              {detail.locked ? (
                <section className="guide-paywall-box">
                  <div className="guide-paywall-title">
                    <Icon name="lock" size={18} />
                    <strong>{t('social.guide.paywallTitle')}</strong>
                  </div>
                  <p className="guide-paywall-desc">{t('social.guide.paywallDesc')}</p>
                  <div className="guide-paywall-cost-row">
                    <span>{t('social.guide.unlockNeedLabel')}</span>
                    <strong className="tone-gold guide-stone-inline">
                      <ItemIcon itemId="currency.spirit-stone" />
                      <span>{formatNumber(detail.unlockPrice)}</span>
                    </strong>
                    <span className="guide-wallet-hint">
                      ({t('social.guide.myStonesLabel', { count: formatNumber(mySpiritStones) })})
                    </span>
                  </div>
                  <button
                    className="primary-btn guide-unlock-btn"
                    disabled={unlocking || mySpiritStones < detail.unlockPrice}
                    onClick={() => setUnlockConfirmOpen(true)}
                    type="button"
                  >
                    <ItemIcon itemId="currency.spirit-stone" />
                    <span>
                      {mySpiritStones < detail.unlockPrice
                        ? t('social.guide.insufficientStones')
                        : t('social.guide.unlockPayBtn', { price: formatNumber(detail.unlockPrice) })}
                    </span>
                  </button>
                </section>
              ) : (
                <div className="guide-detail-body">
                  <GuideRichContent body={detail.body ?? ''} />
                </div>
              )}

              {/* 底部点赞与攻略灵石打赏栏 */}
              <footer className="guide-detail-footer">
                <div className="guide-engagement-bar">
                  <button
                    aria-pressed={detail.likedByMe}
                    className={`guide-like-btn${detail.likedByMe ? ' is-liked' : ''}`}
                    disabled={liking}
                    onClick={handleToggleLike}
                    type="button"
                  >
                    <span>♥</span>
                    <span>{detail.likedByMe ? t('social.guide.likedBtn') : t('social.guide.likeBtn')}</span>
                    <strong>{formatNumber(detail.likeCount)}</strong>
                  </button>

                  <div className="guide-reward-summary">
                    <span>{t('social.forum.commentsShort', { count: formatNumber(detail.commentCount ?? 0) })}</span>
                    {detailBoard === 'guide' && (
                      <>
                        <span>·</span>
                        <span>{t('social.guide.viewsShort', { count: formatNumber(detail.viewCount) })}</span>
                        <span>·</span>
                        <span>{t('social.guide.tippersCount', { count: formatNumber(detail.tipperCount) })}</span>
                        <span>·</span>
                        <span className="guide-stone-inline tone-gold">
                          <ItemIcon itemId="currency.spirit-stone" />
                          <strong>{formatNumber(detail.totalRewardStones)}</strong>
                        </span>
                      </>
                    )}
                    {detailBoard === 'question' && detailStatus === 'resolved' && (
                      <>
                        {(detail.systemMeritGranted ?? 0) > 0 && (
                          <span className="forum-merit-chip">
                            <ItemIcon itemId="item.gongde-bound" />
                            <span>{t('social.forum.systemMeritGrantedBadge', { amount: formatNumber(detail.systemMeritGranted ?? 0) })}</span>
                          </span>
                        )}
                        {(detail.totalMeritTipped ?? 0) > 0 && (
                          <span className="forum-merit-chip is-tradable">
                            <ItemIcon itemId="item.gongde" />
                            <span>{t('social.forum.meritTippedBadge', { amount: formatNumber(detail.totalMeritTipped ?? 0) })}</span>
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {detailBoard === 'guide' && !isDetailMine && !detail.locked && (
                  <div className="guide-tip-box">
                    <div className="guide-tip-header">
                      <strong>{t('social.guide.tipBoxTitle')}</strong>
                      <span className="guide-wallet-hint">
                        {t('social.guide.myStonesLabel', { count: formatNumber(mySpiritStones) })}
                        {detail.myTippedStones > 0 && ` · ${t('social.guide.myTippedLabel', { count: formatNumber(detail.myTippedStones) })}`}
                      </span>
                    </div>
                    <div className="guide-tip-controls">
                      <div className="guide-price-presets">
                        {TIP_PRESETS.map(preset => (
                          <button
                            className={Number(tipInput) === preset ? 'active' : ''}
                            key={preset}
                            onClick={() => setTipInput(String(preset))}
                            type="button"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <div className="guide-tip-input-group">
                        <ItemIcon itemId="currency.spirit-stone" />
                        <input
                          aria-label={t('social.guide.tipAmountAria')}
                          max={GUIDE_MAX_PRICE_STONES}
                          min={1}
                          onChange={e => setTipInput(e.target.value)}
                          step={1}
                          type="number"
                          value={tipInput}
                        />
                        <button
                          className="primary-btn"
                          disabled={tipping}
                          onClick={handleRequestTip}
                          type="button"
                        >
                          {t('social.guide.sendTipBtn')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </footer>

              {/* 通用评论区（付费未解锁攻略隐藏） */}
              {!detail.locked && (
                <section className="forum-comments-section">
                  <h3 className="forum-comments-title">
                    {t('social.forum.commentsTitle', { count: formatNumber(detail.comments?.length ?? 0) })}
                  </h3>

                  {(!detail.comments || detail.comments.length === 0) ? (
                    <p className="forum-comments-empty">{t('social.forum.commentsEmpty')}</p>
                  ) : (
                    <div className="forum-comment-list">
                      {detail.comments.map(comment => {
                        const isCommentMine = selfPlayerId !== null && comment.authorId === selfPlayerId
                        const canAcceptThis = detailBoard === 'question'
                          && detailStatus === 'open'
                          && isDetailMine
                          && !isCommentMine
                        const canTipMeritThis = detailBoard === 'question'
                          && isDetailMine
                          && !isCommentMine
                        return (
                          <div
                            className={`forum-comment-item${comment.isAccepted ? ' is-accepted' : ''}`}
                            key={comment.commentId}
                          >
                            <div className="forum-comment-head">
                              <div
                                className="guide-author-chip is-interactive"
                                onClick={() => requestPlayerCard(comment.authorId)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    requestPlayerCard(comment.authorId)
                                  }
                                }}
                                role="button"
                                tabIndex={0}
                                title={t('social.card.openCardHint')}
                              >
                                <span className="guide-author-avatar-box">
                                  <CharacterAvatar
                                    actorId={resolvePlayerActorId(comment.authorAvatar)}
                                    className="guide-author-avatar"
                                    name={comment.authorName}
                                    role="player"
                                  />
                                </span>
                                <span className="guide-author-name">
                                  {comment.authorZongmenPrefix && (
                                    <em className="guide-zongmen-prefix">[{comment.authorZongmenPrefix}]</em>
                                  )}
                                  {comment.authorName}
                                </span>
                                {comment.authorTopRank && (
                                  <LeaderboardRankBadge badge={comment.authorTopRank} variant="guide" />
                                )}
                              </div>

                              <div className="forum-comment-meta">
                                {comment.isAccepted && (
                                  <span className="forum-status-tag is-resolved">
                                    ✓ {t('social.forum.badgeAcceptedAnswer')}
                                  </span>
                                )}
                                {(comment.meritTippedTotal ?? 0) > 0 && (
                                  <span className="forum-merit-chip is-tradable">
                                    <ItemIcon itemId="item.gongde" />
                                    <span>{t('social.forum.meritTippedBadge', { amount: formatNumber(comment.meritTippedTotal ?? 0) })}</span>
                                  </span>
                                )}
                                <span className="guide-card-time">{formatShortTime(comment.createdAt)}</span>
                              </div>
                            </div>

                            <div className="forum-comment-body">
                              <GuideRichContent body={comment.body} />
                            </div>

                            {(canAcceptThis || canTipMeritThis || (isCommentMine && !comment.isAccepted)) && (
                              <div className="forum-comment-actions">
                                {canAcceptThis && (
                                  <button
                                    className="primary-btn forum-comment-btn"
                                    onClick={() => {
                                      setAcceptTarget(comment)
                                      setAcceptTipInput('0')
                                    }}
                                    type="button"
                                  >
                                    ✓ {t('social.forum.acceptAnswerBtn')}
                                  </button>
                                )}
                                {canTipMeritThis && (
                                  <button
                                    className="inline-modify-btn forum-comment-btn"
                                    onClick={() => {
                                      setMeritTipTarget(comment)
                                      setMeritTipInput('10')
                                    }}
                                    type="button"
                                  >
                                    <ItemIcon itemId="item.gongde" />
                                    <span>{t('social.forum.tipMeritBtn')}</span>
                                  </button>
                                )}
                                {isCommentMine && !comment.isAccepted && (
                                  <button
                                    className="danger inline-modify-btn forum-comment-btn"
                                    disabled={deletingCommentId === comment.commentId}
                                    onClick={() => { void handleDeleteComment(comment.commentId) }}
                                    type="button"
                                  >
                                    {t('social.forum.commentDeleteBtn')}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {canCommentOnDetail ? (
                    <form className="forum-comment-form" onSubmit={e => { void handleSubmitComment(e) }}>
                      <textarea
                        onChange={e => setCommentInput(e.target.value)}
                        placeholder={t('social.forum.commentPlaceholder')}
                        rows={3}
                        value={commentInput}
                      />
                      <div className="forum-comment-form-bar">
                        <span className={`forum-char-counter${commentRuneCount > MAX_COMMENT_RUNES ? ' is-over' : ''}`}>
                          {commentRuneCount} / {MAX_COMMENT_RUNES}
                        </span>
                        <button
                          className="primary-btn"
                          disabled={commentSubmitting || commentRuneCount < 1 || commentRuneCount > MAX_COMMENT_RUNES}
                          type="submit"
                        >
                          {commentSubmitting ? t('social.forum.commentSubmitting') : t('social.forum.commentSubmitBtn')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="forum-comment-locked-hint">
                      {detailBoard === 'question'
                        ? t('social.forum.commentLockedQuestion')
                        : t('social.forum.commentLockedTrade')}
                    </p>
                  )}
                </section>
              )}
            </article>
          )}
        </div>
      )}

      {/* 攻略完整编辑器 */}
      <GuideEditorModal
        editingPost={editingPost}
        onClose={() => {
          if (!editorSubmitting) {
            setGuideEditorOpen(false)
            setEditingPost(null)
          }
        }}
        onSubmit={handleEditorSubmit}
        open={guideEditorOpen}
        submitting={editorSubmitting}
      />

      {/* 提问 / Bug / 交易轻量编辑器 */}
      {board !== 'guide' && (
        <ForumPostEditorModal
          board={board}
          editingPost={editingPost}
          onClose={() => {
            if (!editorSubmitting) {
              setSimpleEditorOpen(false)
              setEditingPost(null)
            }
          }}
          onSubmit={payload => handleEditorSubmit(payload)}
          open={simpleEditorOpen}
          submitting={editorSubmitting}
        />
      )}

      {/* 提问采纳并结帖弹窗（系统发 10 绑定功德 + 可选流通功德打赏） */}
      <Modal
        labelledBy="forum-accept-modal-title"
        onClose={() => { if (!accepting) setAcceptTarget(null) }}
        open={acceptTarget !== null}
        size="small"
      >
        <div className="modal-header">
          <h3 className="modal-title" id="forum-accept-modal-title">{t('social.forum.acceptModalTitle')}</h3>
        </div>
        <div className="forum-merit-modal">
          <p className="forum-merit-desc">
            {t('social.forum.acceptModalDesc', { name: acceptTarget?.authorName ?? '' })}
          </p>
          <p className="forum-merit-note">{t('social.forum.acceptSystemRewardHint')}</p>
          <div className="forum-merit-field">
            <div className="forum-editor-label-bar">
              <span className="forum-editor-label">{t('social.forum.acceptOptionalTipLabel')}</span>
              <span className="guide-wallet-hint">
                {t('social.forum.myTradableMeritLabel', { count: formatNumber(myTradableMerit) })}
              </span>
            </div>
            <div className="guide-price-presets">
              {ACCEPT_TIP_PRESETS.map(preset => (
                <button
                  className={Number(acceptTipInput) === preset ? 'active' : ''}
                  key={preset}
                  onClick={() => setAcceptTipInput(String(preset))}
                  type="button"
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="guide-tip-input-group">
              <ItemIcon itemId="item.gongde" />
              <input
                max={MAX_MERIT_TIP}
                min={0}
                onChange={e => setAcceptTipInput(e.target.value)}
                step={1}
                type="number"
                value={acceptTipInput}
              />
            </div>
            <p className="forum-editor-hint">{t('social.forum.meritTradableOnlyHint')}</p>
          </div>
          <div className="forum-editor-footer">
            <button className="inline-modify-btn" disabled={accepting} onClick={() => setAcceptTarget(null)} type="button">
              {t('common.cancel')}
            </button>
            <button className="primary-btn" disabled={accepting} onClick={() => { void handleConfirmAccept() }} type="button">
              {t('social.forum.acceptConfirmBtn')}
            </button>
          </div>
        </div>
      </Modal>

      {/* 提问回答单独打赏流通功德弹窗 */}
      <Modal
        labelledBy="forum-tip-merit-modal-title"
        onClose={() => { if (!tippingMerit) setMeritTipTarget(null) }}
        open={meritTipTarget !== null}
        size="small"
      >
        <div className="modal-header">
          <h3 className="modal-title" id="forum-tip-merit-modal-title">{t('social.forum.tipMeritModalTitle')}</h3>
        </div>
        <div className="forum-merit-modal">
          <p className="forum-merit-desc">
            {t('social.forum.tipMeritModalDesc', {
              name: meritTipTarget?.authorName ?? '',
              max: formatNumber(MAX_MERIT_TIP),
            })}
          </p>
          <div className="forum-merit-field">
            <div className="forum-editor-label-bar">
              <span className="guide-wallet-hint">
                {t('social.forum.myTradableMeritLabel', { count: formatNumber(myTradableMerit) })}
              </span>
            </div>
            <div className="guide-price-presets">
              {MERIT_TIP_PRESETS.map(preset => (
                <button
                  className={Number(meritTipInput) === preset ? 'active' : ''}
                  key={preset}
                  onClick={() => setMeritTipInput(String(preset))}
                  type="button"
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="guide-tip-input-group">
              <ItemIcon itemId="item.gongde" />
              <input
                max={MAX_MERIT_TIP}
                min={1}
                onChange={e => setMeritTipInput(e.target.value)}
                step={1}
                type="number"
                value={meritTipInput}
              />
            </div>
          </div>
          <div className="forum-editor-footer">
            <button className="inline-modify-btn" disabled={tippingMerit} onClick={() => setMeritTipTarget(null)} type="button">
              {t('common.cancel')}
            </button>
            <button className="primary-btn" disabled={tippingMerit} onClick={() => { void handleConfirmTipMerit() }} type="button">
              {t('social.forum.tipMeritConfirmBtn')}
            </button>
          </div>
        </div>
      </Modal>

      {/* 付费解锁二次确认 */}
      <ConfirmDialog
        confirmLabel={t('social.guide.confirmUnlockBtn')}
        description={t('social.guide.confirmUnlockDesc', {
          price: formatNumber(detail?.unlockPrice ?? 0),
          title: detail?.title ?? '',
        })}
        onClose={() => setUnlockConfirmOpen(false)}
        onConfirm={() => { void handleConfirmUnlock() }}
        open={unlockConfirmOpen}
        title={t('social.guide.confirmUnlockTitle')}
      />

      {/* 攻略灵石打赏二次确认 */}
      <ConfirmDialog
        confirmLabel={t('social.guide.sendTipBtn')}
        description={t('social.guide.confirmTipDesc', {
          amount: formatNumber(pendingTipAmount ?? 0),
          author: detail?.authorName ?? '',
        })}
        onClose={() => setPendingTipAmount(null)}
        onConfirm={() => { void handleConfirmTip() }}
        open={pendingTipAmount !== null}
        title={t('social.guide.confirmTipTitle')}
      />

      {/* 删除二次确认 */}
      <ConfirmDialog
        confirmLabel={t('social.guide.deleteBtn')}
        danger
        description={detailBoard === 'guide' ? t('social.guide.confirmDeleteDesc') : t('social.forum.confirmDeleteDesc')}
        onClose={() => setDeleteConfirmOpen(false)}
        onConfirm={() => { void handleConfirmDelete() }}
        open={deleteConfirmOpen}
        title={detailBoard === 'guide' ? t('social.guide.confirmDeleteTitle') : t('social.forum.confirmDeleteTitle')}
      />
    </div>
  )
})
