import { memo, useId, useMemo, useState } from 'react'
import { formatNumber } from '../game/format'
import { traitMainTagLabel } from '../game/traitCatalog'
import { finishPendingAwakening, markPendingAwakeningUncertain, rememberPendingAwakening, usePendingAwakening } from '../game/traitAwakeningSettlement'
import { refreshTraitCatalog, useTraitCatalog } from '../game/useTraitCatalog'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { createRequestId, type TraitAwakenChoiceRequestDto } from '../network/protocol'
import { gameClient } from '../network/gameClient'
import type { InventoryItem } from '../game/types'
import { AwakeningSettlementButton } from './AwakeningSettlementButton'
import { Modal } from './Modal'
import { QuantitySelector } from './QuantitySelector'

/** 自选觉醒石的独立特质选择界面。批量数量只作用于当前选中的同一特质。 */
export const AwakeningChoiceDialog = memo(function AwakeningChoiceDialog({ item, onClose }: {
  item: InventoryItem
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const playerId = useGameStore(state => state.playerId)
  const { catalog, status } = useTraitCatalog(true)
  const pendingRequestId = usePendingAwakening(playerId)
  const [quantity, setQuantity] = useState(1)
  const [mainTag, setMainTag] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedTraitId, setSelectedTraitId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [staleRevision, setStaleRevision] = useState<string | null>(null)

  const max = Math.max(1, Math.min(Math.floor(item.amount), catalog?.maxBatchQuantity ?? 1))
  const useQuantity = Math.min(max, quantity)
  const stale = staleRevision !== null && catalog?.revision === staleRevision
  const filteredTraits = useMemo(() => {
    if (!catalog) return []
    const normalized = query.trim().toLocaleLowerCase()
    return catalog.traits.filter(trait => {
      if (mainTag !== 'all' && !trait.mainTagIds.includes(mainTag)) return false
      if (!normalized) return true
      return trait.name.toLocaleLowerCase().includes(normalized)
        || trait.description.toLocaleLowerCase().includes(normalized)
    })
  }, [catalog, mainTag, query])
  const selectedTrait = catalog?.byId.get(selectedTraitId ?? '') ?? null
  const canSubmit = status === 'ready' && !stale && selectedTrait !== null && !pending && !pendingRequestId

  const confirm = () => {
    if (!playerId || !catalog || !canSubmit || !selectedTrait) return
    const request: TraitAwakenChoiceRequestDto = {
      quantity: useQuantity,
      catalogRevision: catalog.revision,
      traitId: selectedTrait.id,
    }
    const requestId = createRequestId()
    const sent = gameClient.sendCommand('trait.awaken.choose', request, 0, (ok, code) => {
      setPending(false)
      if (!ok && (code === undefined || code === 'AWAKENING_SETTLEMENT_UNKNOWN' || code === 'MESSAGE_FAILED')) {
        markPendingAwakeningUncertain(playerId, requestId)
        return
      }
      finishPendingAwakening(playerId, requestId)
      if (ok) onClose()
      else if (code === 'AWAKENING_CATALOG_CHANGED') {
        setStaleRevision(request.catalogRevision)
        void refreshTraitCatalog()
      }
    }, requestId)
    if (sent) {
      rememberPendingAwakening(playerId, requestId)
      setPending(true)
    }
  }

  return (
    <Modal dismissible={!pending} labelledBy={titleId} onClose={onClose} open size="medium">
      <div className="awakening-choice-dialog">
        <header className="awakening-choice-header">
          <h2 id={titleId}>{t('app.awakeningChoice.title')}</h2>
          <p className="text-dim">{t('app.awakeningChoice.description')}</p>
        </header>
        {pendingRequestId ? (
          <div className="awakening-choice-pending">
            <p>{pending ? t('app.awakeningPool.checking') : t('app.awakeningPool.pending')}</p>
            {playerId && <AwakeningSettlementButton className="confirm-primary" disabled={pending} onConfirmed={onClose}
              playerId={playerId} requestId={pendingRequestId} />}
          </div>
        ) : (
          <>
            <div className="awakening-choice-toolbar">
              <input aria-label={t('app.awakeningChoice.searchAria')} onChange={event => setQuery(event.target.value)}
                placeholder={t('app.awakeningChoice.searchPlaceholder')} type="search" value={query} />
              <select aria-label={t('app.awakeningChoice.tagAria')} onChange={event => setMainTag(event.target.value)} value={mainTag}>
                <option value="all">{t('app.awakeningPool.all')}</option>
                {catalog?.activeMainTagIds.map(tag => <option key={tag} value={tag}>{traitMainTagLabel(t, tag)}</option>)}
              </select>
            </div>
            <div aria-live="polite" className="awakening-choice-summary">
              {status === 'error' || stale ? <button className="option-toggle-btn" onClick={() => void refreshTraitCatalog()} type="button">{t('app.awakeningPool.retry')}</button>
                : status !== 'ready' ? t('app.awakeningPool.loading')
                  : t('app.awakeningChoice.count', { count: filteredTraits.length })}
            </div>
            <div aria-label={t('app.awakeningChoice.listAria')} className="awakening-choice-grid" role="listbox">
              {filteredTraits.map(trait => (
                <button aria-selected={selectedTraitId === trait.id} className={`awakening-choice-card${selectedTraitId === trait.id ? ' is-selected' : ''}`}
                  key={trait.id} onClick={() => setSelectedTraitId(trait.id)} role="option" type="button">
                  <strong>{trait.name}</strong>
                  <span>{trait.description}</span>
                </button>
              ))}
              {status === 'ready' && filteredTraits.length === 0 && <div className="awakening-choice-empty">{t('app.awakeningChoice.empty')}</div>}
            </div>
            <div className="awakening-choice-selection">
              <span>{selectedTrait ? t('app.awakeningChoice.selected', { name: selectedTrait.name }) : t('app.awakeningChoice.unselected')}</span>
              <QuantitySelector ariaLabel={t('app.awakeningChoice.quantityAria')} max={max}
                onChange={value => setQuantity(Math.max(1, Math.min(max, value)))}
                presets={[1, 10, 100, max].filter((value, index, values) => value <= max && values.indexOf(value) === index)} value={useQuantity} />
            </div>
            <footer className="confirm-dialog-actions">
              <button disabled={pending} onClick={onClose} type="button">{t('common.cancel')}</button>
              <button className="confirm-primary" disabled={!canSubmit} onClick={confirm} type="button">
                {pending ? t('app.awakeningChoice.submitting') : t('app.awakeningChoice.confirm', { quantity: formatNumber(useQuantity) })}
              </button>
            </footer>
          </>
        )}
      </div>
    </Modal>
  )
})
