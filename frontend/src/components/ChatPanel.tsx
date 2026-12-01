import { useChatImageGeneration } from './useChatImageLease'
import { useZongmenStore } from '../game/zongmenStore'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useGameStore } from '../game/gameStore'
import { useSocialStore } from '../game/socialStore'
import { useT } from '../i18n'
import {
  chatService,
  conversationKey,
  friendScopeKey,
  selectAggregateMessages,
  selectChannelMessages,
  selectFriendMessages,
} from '../logging/chatService'
import { filterLogEntries, gameLogService } from '../logging/gameLogService'
import type { ChatChannel } from '../network/protocol'
import { gameClient } from '../network/gameClient'
import { FeedList, mergeFeedItems, toChatFeedItems, toLogFeedItems, useStickyScroll } from './LogFeed'
import { EMPTY_CHAT_DRAFT, MAX_CHAT_BODY_LENGTH, useChatDraftStore } from '../logging/chatDraftStore'
import { ChatQuote } from './ChatQuote'
import { FloatingPopover } from './FloatingPopover'
import { PresenceBadge } from './PresenceBadge'
import { ChatEmojiPicker } from './ChatEmojiPicker'
import { Icon } from './Icon'
import { computeBlobSha256, uploadChatImage } from '../game/chatImageUploadService'
import { chatStickerService, MAX_CUSTOM_STICKERS } from '../game/chatStickerService'
import { useMountedTimeout } from '../hooks/useMountedTimeout'
/**
 * 传音输入框组件 (ChatComposer)
 *
 * 按会话订阅草稿：切页不丢失，消息高频刷新不会重建输入框。
 */
interface ChatComposerProps {
  channel: ChatChannel
  scope: string
  targetPlayerId?: string | null
  hint?: string
}

const ChatComposer = memo(function ChatComposer(props: ChatComposerProps): React.JSX.Element {
  const generation = useChatImageGeneration()
  return <SessionChatComposer key={JSON.stringify([generation, props.channel, props.scope])} {...props} generation={generation} />
})

function SessionChatComposer({ channel, scope, targetPlayerId, hint, generation }: ChatComposerProps & { generation: number }): React.JSX.Element {
  const isCurrentSession = () => generation === chatStickerService.getGeneration()
  const t = useT()
  const mountedTimeout = useMountedTimeout()
  const key = conversationKey(channel, scope)
  const draft = useChatDraftStore(state => state.drafts.get(key) ?? EMPTY_CHAT_DRAFT)
  const shouldFocus = useChatDraftStore(state => state.focusKey === key)
  const setDraft = (body: string): void => useChatDraftStore.getState().edit(key, previous => ({ ...previous, body }))
  const [pickerOpen, setPickerOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [sending, setSending] = useState(false)
  const disabled = hint !== undefined
  useLayoutEffect(() => {
    if (!shouldFocus || !inputRef.current || uploading || sending) return
    const input = inputRef.current
    useChatDraftStore.getState().consumeFocus(key)
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
  }, [key, shouldFocus, disabled, uploading, sending])
  const handleInsertText = (text: string): void => {
    if (!isCurrentSession()) return
    const input = inputRef.current
    const body = useChatDraftStore.getState().drafts.get(key)?.body ?? ''
    if (!input) {
      if (!useChatDraftStore.getState().append(key, text)) useGameStore.getState().setNotice(t('combat.chat.tooLong'))
      return
    }
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? input.value.length
    const before = body.slice(0, start)
    const after = body.slice(end)
    const next = before + text + after
    if (next.length > MAX_CHAT_BODY_LENGTH) {
      useGameStore.getState().setNotice(t('combat.chat.tooLong'))
      return
    }
    setDraft(next)
    mountedTimeout(() => {
      input.focus()
      const newPos = start + text.length
      input.setSelectionRange(newPos, newPos)
    }, 20)
  }
  const handlePaste = async (event: React.ClipboardEvent<HTMLInputElement>): Promise<void> => {
    if (!isCurrentSession()) return
    const items = event.clipboardData?.items
    if (!items) return

    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.type.startsWith('image/')) {
        event.preventDefault()
        const blob = item.getAsFile()
        if (!blob) return

        if (uploading) return
        setUploading(true)
        useGameStore.getState().setNotice(t('combat.chat.uploadingImage'))
        try {
          const sha256 = await computeBlobSha256(blob).catch(() => '')
          if (!isCurrentSession()) return
          const existing = sha256 ? chatStickerService.findSticker(sha256) : undefined
          if (existing) {
            const ready = await chatStickerService.ensureStickerReadyForSend(existing.url, b => uploadChatImage(b))
            if (!isCurrentSession()) return
            await chatStickerService.saveImageBlob(ready.url, blob, sha256)
            if (!isCurrentSession()) return
            handleInsertText(ready.url)
            useGameStore.getState().setNotice(
              ready.healed ? t('combat.chat.stickerHealedInserted') : t('combat.chat.uploadReused')
            )
            return
          }

          const uploaded = await uploadChatImage(blob)
          if (!isCurrentSession()) return
          handleInsertText(uploaded.url)
          const addRes = chatStickerService.addCustomStickerDetailed(uploaded.url, {
            sha256: uploaded.sha256,
            mime: uploaded.mime,
            blob: uploaded.blob,
            skipCacheFetch: true,
          })
          if (addRes.reason === 'limit') {
            useGameStore.getState().setNotice(
              t('combat.chat.stickerPasteLimitNotice', { max: MAX_CUSTOM_STICKERS })
            )
          } else {
            useGameStore.getState().setNotice(
              uploaded.transcodedFromGif ? t('combat.chat.stickerGifConverted') : t('combat.chat.uploadSuccess')
            )
          }
        } catch (err: unknown) {
          if (!isCurrentSession()) return
          const errMsg = err instanceof Error ? err.message : t('combat.chat.uploadFailed')
          useGameStore.getState().setNotice(
            errMsg === 'IMAGE_TOO_LARGE' ? t('combat.chat.uploadImageTooLarge') : t('combat.chat.uploadFailed')
          )
        } finally {
          if (isCurrentSession()) setUploading(false)
        }
        return
      }
    }
  }


  const submit = async (): Promise<void> => {
    const body = draft.body.trim()
    if (!isCurrentSession() || body.length === 0 || sending || uploading) return
    setSending(true)
    try {
      const prepared = await chatStickerService.prepareDraftStickersForSend(body)
      if (!isCurrentSession()) return
      if (!prepared.ok) {
        useGameStore.getState().setNotice(t('combat.chat.stickerMissingLocalBlob'))
        return
      }
      if (prepared.healedCount > 0) {
        useGameStore.getState().setNotice(t('combat.chat.stickerHealedInserted'))
      }
      if (prepared.body.length > MAX_CHAT_BODY_LENGTH) {
        useGameStore.getState().setNotice(t('combat.chat.tooLong'))
        return
      }
      const sent = await new Promise<boolean>(resolve => {
        if (!gameClient.sendChat(channel, prepared.body, targetPlayerId, draft.quote?.messageId, resolve)) resolve(false)
      })
      if (sent && isCurrentSession()) {
        // 服务端受理后才清草稿，保留发送等待期间可能新增的内容。
        useChatDraftStore.getState().edit(key, current => current === draft ? EMPTY_CHAT_DRAFT : current)
        setPickerOpen(false)
      }
    } finally {
      if (isCurrentSession()) setSending(false)
    }
  }
  if (disabled) return <p className="chat-composer-hint">{hint}</p>

  return (
    <form
      className="chat-composer"
      onSubmit={event => {
        event.preventDefault()
        void submit()
      }}
    >
      {draft.quote && (
        <ChatQuote quote={draft.quote} onRemove={() => useChatDraftStore.getState().edit(key, current => ({ ...current, quote: null }))} />
      )}
      <FloatingPopover
        className="chat-emoji-popover"
        content={
          <ChatEmojiPicker
            onClose={() => setPickerOpen(false)}
            onSelectEmoji={handleInsertText}
            onSelectSticker={handleInsertText}
          />
        }
        interactive
        onOpenChange={setPickerOpen}
        open={pickerOpen}
        placement="top"
        size="medium"
        trigger="manual"
        triggerAs="div"
        triggerClassName="chat-emoji-trigger"
      >
        <button
          aria-label={t('combat.chat.emojiPickerAria')}
          className={`chat-emoji-btn ${pickerOpen ? 'is-active' : ''}`}
          onClick={() => setPickerOpen(prev => !prev)}
          title={t('combat.chat.emojiPickerAria')}
          type="button"
        >
          <Icon name="smile" size={16} />
        </button>
      </FloatingPopover>
      <input
        aria-label={t('combat.chat.inputAria')}
        disabled={uploading || sending}
        maxLength={MAX_CHAT_BODY_LENGTH}
        onChange={event => setDraft(event.target.value)}
        onPaste={handlePaste}
        placeholder={uploading ? t('combat.chat.uploadingImage') : t('combat.chat.placeholder')}
        ref={inputRef}
        value={draft.body}
      />
      <button disabled={draft.body.trim().length === 0 || uploading || sending} type="submit">{t('combat.chat.send')}</button>
    </form>
  )
}

/**
 * 传音频道面板 (ChatChannelPanel)
 *
 * 世界 / 附近 / 队伍三个「单会话」频道共用同一模板：历史回放 + 实时消息 + 输入框。
 */
export function ChatChannelPanel({ channel }: { channel: Exclude<ChatChannel, 'friend'> }): React.JSX.Element {
  const t = useT()
  const nodeId = useGameStore(state => state.world.nodeId)
  const partyId = useSocialStore(state => state.party?.partyId ?? null)
  const zongmenId = useZongmenStore(state => state.zongmen?.zongmenId ?? null)
  const chatState = useSyncExternalStore(chatService.subscribe, chatService.getSnapshot)
  const scope = (channel === 'nearby' ? nodeId : channel === 'party' ? partyId : channel === 'sect' ? zongmenId : '') ?? ''
  const messages = selectChannelMessages(chatState, channel, scope)
  const items = useMemo(() => toChatFeedItems(messages), [messages])
  const { listRef, onScroll } = useStickyScroll(chatState.revision, scope)

  // 历史回放按频道作用域拉取：世界频道仅挂载时一次，附近随节点、队伍随队伍变化；
  // 三频道共用 [nodeId, partyId] 依赖会让赶路换节点连带重拉世界/队伍整段历史。
  const historyScope = channel === 'nearby' ? nodeId : channel === 'party' ? partyId : channel === 'sect' ? zongmenId : null
  useEffect(() => {
    gameClient.requestChatHistory(channel)
  }, [channel, historyScope])

  const hint = channel === 'nearby' && !nodeId
    ? t('combat.chat.nearbyUnavailable')
    : channel === 'party' && !partyId
      ? t('combat.chat.partyUnavailable')
      : channel === 'sect' && !zongmenId ? t('social.zongmen.noZongmen') : undefined

  return (
    <>
      <ol className="event-log" onScroll={onScroll} ref={listRef}>
        {items.length === 0 ? <li className="log-state-row">{t('combat.chat.empty')}</li> : <FeedList items={items} />}
      </ol>
      <ChatComposer channel={channel} scope={scope} hint={hint} />
    </>
  )
}

/**
 * 好友私聊频道面板 (FriendChannelPanel)
 *
 * 左列为好友列表与好友申请处理，右列为与当前选中好友的私聊记录与输入框。
 */
export function FriendChannelPanel(): React.JSX.Element {
  const t = useT()
  const friends = useSocialStore(state => state.friends)
  const incoming = useSocialStore(state => state.incomingRequests)
  const outgoing = useSocialStore(state => state.outgoingRequests)
  const activeFriendId = useSocialStore(state => state.activeFriendId)
  const setActiveFriend = useSocialStore(state => state.setActiveFriend)
  const chatState = useSyncExternalStore(chatService.subscribe, chatService.getSnapshot)
  const [searchName, setSearchName] = useState('')

  const activeFriend = friends.find(friend => friend.playerId === activeFriendId) ?? null
  const scope = activeFriend && chatState.playerId ? friendScopeKey(chatState.playerId, activeFriend.playerId) : ''
  const messages = useMemo(
    () => (activeFriendId === null ? [] : selectFriendMessages(chatState, activeFriendId)),
    [chatState, activeFriendId],
  )
  const items = useMemo(() => toChatFeedItems(messages), [messages])
  const { listRef, onScroll } = useStickyScroll(chatState.revision)

  useEffect(() => {
    if (activeFriendId !== null) gameClient.requestChatHistory('friend', activeFriendId)
  }, [activeFriendId])

  const submitRequest = (): void => {
    const name = searchName.trim()
    if (name.length === 0) return
    if (gameClient.sendSocialAction('friend.request', undefined, name)) setSearchName('')
  }

  return (
    <div className="chat-friend-layout">
      <aside className="chat-friend-side">
        <section className="chat-side-section">
          <h4>{t('combat.chat.addFriendHeading')}</h4>
          <form
            className="chat-composer chat-composer--compact"
            onSubmit={event => {
              event.preventDefault()
              submitRequest()
            }}
          >
            <input
              aria-label={t('combat.chat.addFriendAria')}
              maxLength={64}
              onChange={event => setSearchName(event.target.value)}
              placeholder={t('combat.chat.addFriendPlaceholder')}
              value={searchName}
            />
            <button disabled={searchName.trim().length === 0} type="submit">{t('combat.chat.addFriendAction')}</button>
          </form>
        </section>

        {incoming.length > 0 && (
          <section className="chat-side-section">
            <h4>{t('combat.chat.incomingHeading')}</h4>
            <ul className="chat-entry-list">
              {incoming.map(request => (
                <li key={request.requestId}>
                  <span className="chat-entry-name">{request.displayName}</span>
                  <span className="chat-entry-actions">
                    <button onClick={() => gameClient.sendSocialAction('friend.accept', request.playerId)} type="button">
                      {t('combat.chat.accept')}
                    </button>
                    <button onClick={() => gameClient.sendSocialAction('friend.reject', request.playerId)} type="button">
                      {t('combat.chat.reject')}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {outgoing.length > 0 && (
          <section className="chat-side-section">
            <h4>{t('combat.chat.outgoingHeading')}</h4>
            <ul className="chat-entry-list">
              {outgoing.map(request => (
                <li key={request.requestId}>
                  <span className="chat-entry-name">{t('combat.chat.outgoingPending', { name: request.displayName })}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="chat-side-section">
          <h4>{t('combat.chat.friendsHeading')}</h4>
          <ul className="chat-entry-list">
            {friends.map(friend => (
              <li className={friend.playerId === activeFriendId ? 'is-active' : ''} key={friend.playerId}>
                <button
                  className="chat-entry-select"
                  onClick={() => setActiveFriend(friend.playerId)}
                  type="button"
                >
                  <span className="chat-entry-name">{friend.displayName}</span>
                  <PresenceBadge
                    offlineIdleDeadlineUnixMilliseconds={friend.offlineIdleDeadlineUnixMilliseconds}
                    online={friend.online}
                    presenceStatus={friend.presenceStatus}
                  />
                </button>
                <span className="chat-entry-actions">
                  <button onClick={() => gameClient.sendSocialAction('friend.remove', friend.playerId)} type="button">
                    {t('combat.chat.removeFriend')}
                  </button>
                </span>
              </li>
            ))}
            {friends.length === 0 && <li className="chat-entry-empty">{t('combat.chat.noFriends')}</li>}
          </ul>
        </section>
      </aside>

      <section className="chat-friend-main">
        <ol className="event-log" onScroll={onScroll} ref={listRef}>
          {activeFriend === null
            ? <li className="log-state-row">{t('combat.chat.selectFriend')}</li>
            : items.length === 0
              ? <li className="log-state-row">{t('combat.chat.empty')}</li>
              : <FeedList items={items} />}
        </ol>
        <ChatComposer
          channel="friend"
          hint={activeFriend === null ? t('combat.chat.selectFriend') : undefined}
          scope={scope}
          targetPlayerId={activeFriend?.playerId}
        />
      </section>
    </div>
  )
}

/**
 * 队伍频道面板 (PartyChannelPanel)
 *
 * 展示队伍成员与队伍群聊；未组队时给出通过好友邀请组队的入口。
 */
export function PartyChannelPanel(): React.JSX.Element {
  const t = useT()
  const party = useSocialStore(state => state.party)
  const invitation = useSocialStore(state => state.partyInvitation)
  const friends = useSocialStore(state => state.friends)
  const chatState = useSyncExternalStore(chatService.subscribe, chatService.getSnapshot)
  const partyId = party?.partyId ?? null
  const messages = selectChannelMessages(chatState, 'party', partyId ?? '')
  const items = useMemo(() => toChatFeedItems(messages), [messages])
  const { listRef, onScroll } = useStickyScroll(chatState.revision)

  // 依赖取队伍 ID 标量而非 party 对象身份：任何影响本人的社交推送都会换 party 对象，
  // 对象身份依赖会在聊天内容未变时整段重拉队伍历史。
  useEffect(() => {
    if (partyId !== null) gameClient.requestChatHistory('party')
  }, [partyId])

  const partyMemberIds = new Set(party?.members.map(member => member.playerId) ?? [])
  const invitableFriends = friends.filter(friend => !partyMemberIds.has(friend.playerId))

  return (
    <div className="chat-party-layout">
      {invitation && (
        <div className="chat-invitation">
          <span>{t('combat.chat.partyInvitedBy', { name: invitation.inviterName })}</span>
          <span className="chat-entry-actions">
            <button onClick={() => gameClient.sendSocialAction('party.accept')} type="button">{t('combat.chat.accept')}</button>
            <button onClick={() => gameClient.sendSocialAction('party.decline')} type="button">{t('combat.chat.reject')}</button>
          </span>
        </div>
      )}

      <aside className="chat-party-side">
        <section className="chat-side-section">
          <h4>{t('combat.chat.partyMembersHeading')}</h4>
          <ul className="chat-entry-list">
            {(party?.members ?? []).map(member => (
              <li key={member.playerId}>
                <span className="chat-entry-name">
                  {member.displayName}
                  {party && member.playerId === party.leaderId && <em className="chat-leader-mark">{t('combat.chat.partyLeader')}</em>}
                </span>
                <PresenceBadge
                  offlineIdleDeadlineUnixMilliseconds={member.offlineIdleDeadlineUnixMilliseconds}
                  online={member.online}
                  presenceStatus={member.presenceStatus}
                />
              </li>
            ))}
            {party === null && <li className="chat-entry-empty">{t('combat.chat.partyEmpty')}</li>}
          </ul>
        </section>

        {party === null && friends.length > 0 && (
          <section className="chat-side-section">
            <h4>{t('combat.chat.partyInviteHeading')}</h4>
            <ul className="chat-entry-list">
              {invitableFriends.map(friend => (
                <li key={friend.playerId}>
                  <span className="chat-entry-name">{friend.displayName}</span>
                  <span className="chat-entry-actions">
                    <button onClick={() => gameClient.sendSocialAction('party.invite', friend.playerId)} type="button">
                      {t('combat.chat.partyInvite')}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {party !== null && (
          <section className="chat-side-section">
            <button
              className="chat-leave-button"
              onClick={() => gameClient.sendSocialAction('party.leave')}
              type="button"
            >{t('combat.chat.partyLeave')}</button>
          </section>
        )}
      </aside>

      <section className="chat-party-main">
        <ol className="event-log" onScroll={onScroll} ref={listRef}>
          {party === null
            ? <li className="log-state-row">{t('combat.chat.partyUnavailable')}</li>
            : items.length === 0
              ? <li className="log-state-row">{t('combat.chat.empty')}</li>
              : <FeedList items={items} />}
        </ol>
        <ChatComposer channel="party" scope={partyId ?? ''} hint={party === null ? t('combat.chat.partyUnavailable') : undefined} />
      </section>
    </div>
  )
}

/**
 * 综合分组面板 (AggregatePanel)
 *
 * 只读合并三源：系统日志 + 好友私聊 + 队伍群聊，按时间正序统一渲染。
 */
export function AggregatePanel(): React.JSX.Element {
  const t = useT()
  const logState = useSyncExternalStore(gameLogService.subscribe, gameLogService.getSnapshot)
  const chatState = useSyncExternalStore(chatService.subscribe, chatService.getSnapshot)

  const items = useMemo(() => {
    const systemLogs = filterLogEntries(logState.latest, 'system')
    return mergeFeedItems(toLogFeedItems(systemLogs), toChatFeedItems(selectAggregateMessages(chatState)))
  }, [logState.revision, chatState.revision])

  const { listRef, onScroll } = useStickyScroll(logState.revision + chatState.revision)

  return (
    <ol className="event-log" onScroll={onScroll} ref={listRef}>
      {items.length === 0 ? <li className="log-state-row">{t('combat.chat.empty')}</li> : <FeedList items={items} />}
    </ol>
  )
}
