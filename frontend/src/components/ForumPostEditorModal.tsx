import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildItemChatMarkup } from '../game/chatMarkup'
import { uploadChatImage } from '../game/chatImageUploadService'
import { resolveAssetName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import { countUnicodeRunes, GUIDE_MAX_TITLE_RUNES } from '../game/guideMarkup'
import { parseEnhancementVariant } from '../game/ids'
import type { CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import { resolveApiErrorMessage } from '../network/apiClient'
import type { ForumBoard, ForumTradeSide, GuidePostDetailDto, GuidePostUpsertPayload } from '../network/protocol'
import { getSessionGeneration } from '../network/sessionState'
import { useT } from '../i18n'
import { FORUM_POST_API_ERROR_CODE_MAP } from './GuideEditorModal'
import { ItemIcon } from './ItemDisplay'
import { Modal } from './Modal'

export const FORUM_QUESTION_MAX_RUNES = 200
export const FORUM_BUG_MAX_RUNES = 2_000
export const FORUM_TRADE_MAX_RUNES = 1_000

const EMPTY_INVENTORY: readonly InventoryItem[] = Object.freeze([])
const EMPTY_ITEMS: readonly ItemDefinition[] = Object.freeze([])
const EMPTY_EQUIPMENT: readonly CombatEquipmentDefinition[] = Object.freeze([])

export interface ForumPostEditorModalProps {
  open: boolean
  board: Exclude<ForumBoard, 'guide'>
  editingPost: GuidePostDetailDto | null
  submitting: boolean
  onClose: () => void
  onSubmit: (payload: GuidePostUpsertPayload) => Promise<void>
}

/**
 * 轻量多板块发帖/编辑弹窗：
 * - question（提问）：最简化单输入框（≤ 200 字），零多余表单；
 * - bug（Bug 反馈）：标题（≤ 60 字）+ 描述（≤ 2,000 字）+ 一键上传截图；
 * - trade（交易）：求购 / 出售方向切换 + 标题（≤ 60 字）+ 说明（≤ 1,000 字）+ 快捷插入物品胶囊与截图。
 */
export const ForumPostEditorModal = memo(function ForumPostEditorModal({
  open,
  board,
  editingPost,
  submitting,
  onClose,
  onSubmit,
}: ForumPostEditorModalProps): React.JSX.Element | null {
  const t = useT()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tradeSide, setTradeSide] = useState<ForumTradeSide>('buy')
  const [formError, setFormError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [itemPickerOpen, setItemPickerOpen] = useState(false)
  const [itemSearch, setItemSearch] = useState('')
  const mountedRef = useRef(true)
  const editorSessionRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const shouldSubscribeItems = open && itemPickerOpen && board !== 'question'
  const inventory = useGameStore(shouldSubscribeItems ? state => state.inventory : () => EMPTY_INVENTORY)
  const items = useGameStore(shouldSubscribeItems ? state => state.items : () => EMPTY_ITEMS)
  const equipment = useGameStore(shouldSubscribeItems ? state => state.equipment : () => EMPTY_EQUIPMENT)

  useEffect(() => {
    editorSessionRef.current += 1
    setUploading(false)
    setItemPickerOpen(false)
    setItemSearch('')
    setFormError(null)
    if (!open) return
    if (editingPost) {
      setTitle(editingPost.title)
      setBody(editingPost.body ?? '')
      setTradeSide(editingPost.tradeSide === 'sell' ? 'sell' : 'buy')
    } else {
      setTitle('')
      setBody('')
      setTradeSide('buy')
    }
  }, [open, board, editingPost])

  const maxBodyRunes = board === 'question'
    ? FORUM_QUESTION_MAX_RUNES
    : board === 'bug'
      ? FORUM_BUG_MAX_RUNES
      : FORUM_TRADE_MAX_RUNES

  const titleTrimmed = title.trim()
  const titleRunes = useMemo(() => countUnicodeRunes(titleTrimmed), [titleTrimmed])
  const bodyRunes = useMemo(() => countUnicodeRunes(body.trim()), [body])
  const isTitleValid = board === 'question'
    || (titleRunes >= 1 && titleRunes <= GUIDE_MAX_TITLE_RUNES && !titleTrimmed.includes('\n') && !titleTrimmed.includes('\r'))
  const isBodyValid = bodyRunes >= 1 && bodyRunes <= maxBodyRunes

  const candidateItems = useMemo(() => {
    if (!shouldSubscribeItems) return []
    const keyword = itemSearch.trim().toLowerCase()
    const seen = new Set<string>()
    const result: Array<{ key: string; itemId: string; enhancementLevel: number; label: string }> = []
    for (const entry of inventory) {
      if (!entry.amount || entry.amount <= 0) continue
      const enh = parseEnhancementVariant(entry.variant)
      const dedupeKey = `${entry.itemId}|${enh}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const itemDef = items.find(i => i.itemId === entry.itemId)
      const eqDef = equipment.find(eq => eq.equipmentId === entry.itemId)
      const label = resolveAssetName(t, entry.itemId, itemDef?.name ?? eqDef?.name ?? entry.itemId)
      if (keyword && !label.toLowerCase().includes(keyword) && !entry.itemId.toLowerCase().includes(keyword)) {
        continue
      }
      result.push({ key: dedupeKey, itemId: entry.itemId, enhancementLevel: enh, label })
      if (result.length >= 24) break
    }
    if (result.length < 24 && keyword) {
      for (const def of items) {
        const dedupeKey = `${def.itemId}|0`
        if (seen.has(dedupeKey)) continue
        const label = resolveAssetName(t, def.itemId, def.name)
        if (!label.toLowerCase().includes(keyword) && !def.itemId.toLowerCase().includes(keyword)) continue
        seen.add(dedupeKey)
        result.push({ key: dedupeKey, itemId: def.itemId, enhancementLevel: 0, label })
        if (result.length >= 24) break
      }
      for (const eq of equipment) {
        if (result.length >= 24) break
        const dedupeKey = `${eq.equipmentId}|0`
        if (seen.has(dedupeKey)) continue
        const label = resolveAssetName(t, eq.equipmentId, eq.name)
        if (!label.toLowerCase().includes(keyword) && !eq.equipmentId.toLowerCase().includes(keyword)) continue
        seen.add(dedupeKey)
        result.push({ key: dedupeKey, itemId: eq.equipmentId, enhancementLevel: 0, label })
      }
    }
    return result
  }, [equipment, inventory, itemSearch, items, shouldSubscribeItems, t])

  const handleUploadImage = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const editorSeq = editorSessionRef.current
    const sessionGen = getSessionGeneration()
    setUploading(true)
    setFormError(null)
    try {
      const uploaded = await uploadChatImage(file, { mode: 'temp' })
      if (!mountedRef.current || editorSeq !== editorSessionRef.current || sessionGen !== getSessionGeneration()) return
      const imgAlt = t('social.guide.toolImage')
      setBody(prev => (prev.trim().length > 0 ? `${prev.trimEnd()}\n![${imgAlt}](${uploaded.url})\n` : `![${imgAlt}](${uploaded.url})\n`))
    } catch (err) {
      if (!mountedRef.current || editorSeq !== editorSessionRef.current || sessionGen !== getSessionGeneration()) return
      if ((err as { name?: string } | null)?.name === 'AbortError') return
      if ((err as { code?: string } | null)?.code === 'IMAGE_TOO_LARGE' || (err instanceof Error && err.message === 'IMAGE_TOO_LARGE')) {
        setFormError(t('combat.chat.uploadImageTooLarge'))
      } else {
        setFormError(t('social.guide.uploadFailed'))
      }
    } finally {
      if (mountedRef.current && editorSeq === editorSessionRef.current && sessionGen === getSessionGeneration()) {
        setUploading(false)
      }
    }
  }, [t])

  const handleInsertItem = useCallback((itemId: string, enhancementLevel: number) => {
    const markup = buildItemChatMarkup(itemId, enhancementLevel)
    setBody(prev => (prev.length > 0 && !prev.endsWith(' ') && !prev.endsWith('\n') ? `${prev} ${markup} ` : `${prev}${markup} `))
    setItemPickerOpen(false)
  }, [])

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || uploading) return
    const trimmedBody = body.trim()
    const bodyLen = countUnicodeRunes(trimmedBody)
    if (bodyLen < 1 || bodyLen > maxBodyRunes) {
      setFormError(t('social.guide.errorBodyLength', { max: maxBodyRunes }))
      return
    }
    let finalTitle = title.trim()
    if (board !== 'question') {
      const titleLen = countUnicodeRunes(finalTitle)
      if (titleLen < 1 || titleLen > GUIDE_MAX_TITLE_RUNES || finalTitle.includes('\n') || finalTitle.includes('\r')) {
        setFormError(t('social.guide.errorTitleLength', { max: GUIDE_MAX_TITLE_RUNES }))
        return
      }
    } else {
      finalTitle = ''
    }

    const editorSeq = editorSessionRef.current
    const sessionGen = getSessionGeneration()
    setFormError(null)
    try {
      await onSubmit({
        board,
        title: finalTitle,
        summary: '',
        body: trimmedBody,
        unlockPrice: 0,
        tradeSide: board === 'trade' ? tradeSide : null,
      })
    } catch (err) {
      if (!mountedRef.current || editorSeq !== editorSessionRef.current || sessionGen !== getSessionGeneration()) return
      if ((err as { name?: string } | null)?.name === 'AbortError') return
      setFormError(resolveApiErrorMessage(err, FORUM_POST_API_ERROR_CODE_MAP, 'social.guide.submitFailed', t))
    }
  }, [board, body, maxBodyRunes, onSubmit, submitting, t, title, tradeSide, uploading])

  if (!open) return null

  const modalTitle = editingPost
    ? t(`social.forum.editTitle.${board}`)
    : t(`social.forum.createTitle.${board}`)

  return (
    <Modal
      labelledBy="forum-simple-editor-title"
      onClose={onClose}
      open={open}
      size="medium"
    >
      <div className="modal-header">
        <h3 className="modal-title" id="forum-simple-editor-title">{modalTitle}</h3>
      </div>
      <form className="forum-simple-editor" onSubmit={e => { void handleSubmit(e) }}>
        {board === 'trade' && (
          <div className="forum-editor-row">
            <span className="forum-editor-label">{t('social.forum.tradeSideLabel')}</span>
            <div className="insight-sub-tabs">
              <button
                className={`insight-sub-tab-btn${tradeSide === 'buy' ? ' active' : ''}`}
                onClick={() => setTradeSide('buy')}
                type="button"
              >
                {t('social.forum.tradeBuy')}
              </button>
              <button
                className={`insight-sub-tab-btn${tradeSide === 'sell' ? ' active' : ''}`}
                onClick={() => setTradeSide('sell')}
                type="button"
              >
                {t('social.forum.tradeSell')}
              </button>
            </div>
          </div>
        )}

        {board !== 'question' && (
          <label className="forum-editor-field">
            <span className="forum-editor-label">{t('social.forum.fieldTitle')}</span>
            <input
              maxLength={80}
              onChange={e => setTitle(e.target.value)}
              placeholder={t(`social.forum.titlePlaceholder.${board}`)}
              type="text"
              value={title}
            />
          </label>
        )}

        <label className="forum-editor-field">
          <div className="forum-editor-label-bar">
            <span className="forum-editor-label">{t(`social.forum.fieldBody.${board}`)}</span>
            <span className={`forum-char-counter${bodyRunes > maxBodyRunes ? ' is-over' : ''}`}>
              {bodyRunes} / {maxBodyRunes}
            </span>
          </div>
          <textarea
            onChange={e => setBody(e.target.value)}
            placeholder={t(`social.forum.bodyPlaceholder.${board}`)}
            rows={board === 'question' ? 5 : 8}
            value={body}
          />
        </label>

        {board !== 'question' && (
          <div className="forum-editor-tools">
            <span className="transparent-file-btn-wrap">
              <button
                aria-hidden="true"
                className="inline-modify-btn"
                disabled={uploading}
                style={{ pointerEvents: 'none' }}
                tabIndex={-1}
                type="button"
              >
                {uploading ? t('social.guide.uploadingImage') : t('social.guide.uploadLocalImage')}
              </button>
              <input
                accept="image/*"
                aria-label={uploading ? t('social.guide.uploadingImage') : t('social.guide.uploadLocalImage')}
                disabled={uploading}
                onChange={e => { void handleUploadImage(e) }}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  opacity: 0,
                  cursor: uploading ? 'not-allowed' : 'pointer',
                }}
                type="file"
              />
            </span>
            <button
              className="inline-modify-btn"
              onClick={() => setItemPickerOpen(v => !v)}
              type="button"
            >
              {t('social.guide.toolItem')}
            </button>
          </div>
        )}

        {itemPickerOpen && board !== 'question' && (
          <div className="forum-item-picker">
            <input
              onChange={e => setItemSearch(e.target.value)}
              placeholder={t('social.guide.searchItemPlaceholder')}
              type="text"
              value={itemSearch}
            />
            <div className="forum-item-picker-grid">
              {candidateItems.length === 0 ? (
                <span className="guide-author-minor">{t('social.guide.noCandidateItems')}</span>
              ) : candidateItems.map(item => (
                <button
                  className="forum-item-chip-btn"
                  key={item.key}
                  onClick={() => handleInsertItem(item.itemId, item.enhancementLevel)}
                  type="button"
                >
                  <ItemIcon itemId={item.itemId} />
                  <span>{item.label}{item.enhancementLevel > 0 ? ` +${item.enhancementLevel}` : ''}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {board === 'question' && (
          <p className="forum-editor-hint">{t('social.forum.questionRuleHint')}</p>
        )}
        {board === 'trade' && (
          <p className="forum-editor-hint">{t('social.forum.tradeRuleHint')}</p>
        )}

        {formError && <p className="forum-editor-error">{formError}</p>}

        <div className="forum-editor-footer">
          <button className="inline-modify-btn" disabled={submitting} onClick={onClose} type="button">
            {t('common.cancel')}
          </button>
          <button
            className="primary-btn"
            disabled={submitting || uploading || !isTitleValid || !isBodyValid}
            type="submit"
          >
            {submitting
              ? t('social.guide.submitting')
              : editingPost
                ? t('social.guide.saveEditBtn')
                : t(`social.forum.publishBtn.${board}`)}
          </button>
        </div>
      </form>
    </Modal>
  )
})
