import { memo, useEffect, useMemo, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { useDongfuStore } from '../game/dongfuStore'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { formatInteger, formatRemainingSeconds } from '../game/format'
import { isResidenceNodeId } from '../game/queueLocation'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { useUiStore } from '../uiStore'
import { ConfirmDialog } from './ConfirmDialog'
import { ItemReference } from './ItemDisplay'
import { Modal } from './Modal'
import type { DongfuDto } from '../network/protocol'

const CREATE_SPIRIT_STONE_COST = 10_000
const CREATE_REFINED_IRON_COST = 1_000
const RELOCATE_SPIRIT_STONE_COST = 5_000

/** 改名独立弹窗（2~12 字，无需全服唯一）。 */
const DongfuRenameModal = memo(function DongfuRenameModal({
  open,
  currentName,
  pending,
  onClose,
  onSubmit,
}: {
  open: boolean
  currentName: string
  pending: boolean
  onClose: () => void
  onSubmit: (name: string) => void
}): React.JSX.Element | null {
  const t = useT()
  const [draft, setDraft] = useState(currentName)

  useEffect(() => {
    if (open) setDraft(currentName)
  }, [open, currentName])

  if (!open) return null

  const trimmed = draft.trim()
  const valid = trimmed.length >= 2 && trimmed.length <= 12 && trimmed !== currentName

  return (
    <Modal labelledBy="dongfu-rename-modal-title" onClose={onClose} open={open} size="small">
      <div className="zongmen-modal-body">
        <h3 id="dongfu-rename-modal-title">{t('social.dongfu.renameTitle')}</h3>
        <form
          className="dongfu-rename-form"
          onSubmit={event => {
            event.preventDefault()
            if (!valid || pending) return
            onSubmit(trimmed)
          }}
        >
          <label>
            <span>{t('social.dongfu.nameLabel')}</span>
            <input
              maxLength={12}
              minLength={2}
              onChange={event => setDraft(event.target.value)}
              placeholder={t('social.dongfu.namePlaceholder')}
              required
              value={draft}
            />
          </label>
          <p className="party-card-desc">{t('social.dongfu.nameRuleHint')}</p>
          <div className="zongmen-modal-actions">
            <button onClick={onClose} type="button">{t('common.cancel')}</button>
            <button className="confirm-primary" disabled={pending || !valid} type="submit">
              {t('common.confirm')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  )
})

/** 已开辟个人洞府总览：进入洞府、直达灵田、改名、搬迁（5,000 灵石 + 24h 冷却）与联动说明。 */
const DongfuOwnedView = memo(function DongfuOwnedView({
  own,
  currentNodeId,
  currentAnchorNodeId,
  currentNodeName,
  publicLocation,
  locationName,
  spiritStoneAmount,
}: {
  own: DongfuDto
  currentNodeId: string
  currentAnchorNodeId: string | null
  currentNodeName: string
  publicLocation: boolean
  locationName: (id: string) => string
  spiritStoneAmount: number
}): React.JSX.Element {
  const t = useT()
  const pending = useDongfuStore(state => state.pending)
  const act = useDongfuStore(state => state.act)
  const [renameOpen, setRenameOpen] = useState(false)
  const [relocateConfirmOpen, setRelocateConfirmOpen] = useState(false)
  const [cooldownBaseSec, setCooldownBaseSec] = useState(own.relocateCooldownRemainingSeconds)
  const [cooldownMeasuredAt, setCooldownMeasuredAt] = useState(() => Date.now())
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    setCooldownBaseSec(own.relocateCooldownRemainingSeconds)
    const now = Date.now()
    setCooldownMeasuredAt(now)
    setNowMs(now)
  }, [own.relocateCooldownRemainingSeconds, own.lastRelocatedAtUnixMs])

  const remainingCooldownSec = Math.max(0, Math.ceil(cooldownBaseSec - (nowMs - cooldownMeasuredAt) / 1000))

  useEffect(() => {
    if (remainingCooldownSec <= 0) return undefined
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [remainingCooldownSec > 0])

  const atDongfu = currentNodeId === own.nodeId
  const sameAnchor = (currentAnchorNodeId ?? currentNodeId) === own.anchorNodeId
  const canRelocate = !pending
    && publicLocation
    && currentNodeId !== own.anchorNodeId
    && remainingCooldownSec <= 0
    && spiritStoneAmount >= RELOCATE_SPIRIT_STONE_COST

  const handleEnterOrTravel = (): void => {
    if (atDongfu) return
    const targetNodeId = sameAnchor ? own.nodeId : own.anchorNodeId
    if (!gameClient.sendCommand('world.travel', { targetNodeId })) return
    if (!sameAnchor) useUiStore.getState().setActiveTab('map')
  }

  const handleOpenBuildings = (): void => {
    const ui = useUiStore.getState()
    ui.setActiveTab('map')
    ui.setMapSubTab('buildings')
  }

  return (
    <>
      <div className="party-card">
        <div className="zongmen-overview-header">
          <div className="zongmen-heading">
            <h3>{own.name}</h3>
            <span className="dongfu-badge-tag">{t('social.dongfu.badgeLabel')}</span>
          </div>
          <button disabled={pending} onClick={() => setRenameOpen(true)} type="button">
            {t('social.dongfu.renameBtn')}
          </button>
        </div>
        <p className="zongmen-intro">{t('social.dongfu.intro')}</p>

        <div className="zongmen-stats-grid">
          <div className="zongmen-stat-box">
            <span className="zongmen-stat-label">{t('social.dongfu.anchorLabel')}</span>
            <span className="zongmen-stat-value">{locationName(own.anchorNodeId)}</span>
          </div>
          <div className="zongmen-stat-box">
            <span className="zongmen-stat-label">{t('social.dongfu.statusLabel')}</span>
            <span className="zongmen-stat-value">
              {atDongfu
                ? t('social.dongfu.statusAtDongfu')
                : sameAnchor
                  ? t('social.dongfu.statusSameAnchor')
                  : t('social.dongfu.statusAway')}
            </span>
          </div>
          <div className="zongmen-stat-box">
            <span className="zongmen-stat-label">{t('social.dongfu.discountLabel')}</span>
            <span className="zongmen-stat-value">{t('social.dongfu.discountValue')}</span>
          </div>
          <div className="zongmen-stat-box">
            <span className="zongmen-stat-label">{t('social.dongfu.relocateCooldownLabel')}</span>
            <span className="zongmen-stat-value">
              {remainingCooldownSec > 0
                ? formatRemainingSeconds(remainingCooldownSec)
                : t('social.dongfu.relocateReady')}
            </span>
          </div>
        </div>

        <div className="zongmen-quick-actions">
          <button className="confirm-primary" disabled={atDongfu} onClick={handleEnterOrTravel} type="button">
            {atDongfu
              ? t('social.dongfu.currentAtDongfu')
              : sameAnchor
                ? t('social.dongfu.enter')
                : t('social.dongfu.goAnchor')}
          </button>
          {atDongfu && (
            <button onClick={handleOpenBuildings} type="button">
              {t('social.dongfu.openBuildings')}
            </button>
          )}
        </div>

        <div className="zongmen-manage-box">
          <span className="zongmen-manage-box-title">{t('social.dongfu.relocateHeading')}</span>
          <p className="party-card-desc">
            <span className="zongmen-cost-label">{t('social.dongfu.relocateCostLabel')}</span>
            <ItemReference amount={RELOCATE_SPIRIT_STONE_COST} itemId="currency.spirit-stone" />
            {' · '}
            {t('social.dongfu.relocateKeepHint')}
          </p>
          <p className={`party-card-desc${publicLocation ? '' : ' is-warning'}`}>
            <span className="zongmen-cost-label">{t('social.dongfu.currentTargetLabel')}</span>
            <strong>{publicLocation ? currentNodeName : t('social.dongfu.needPublicNode')}</strong>
          </p>
          <div className="zongmen-actions">
            <button
              disabled={!canRelocate}
              onClick={() => setRelocateConfirmOpen(true)}
              type="button"
            >
              {remainingCooldownSec > 0
                ? t('social.dongfu.relocateCooldownBtn', { time: formatRemainingSeconds(remainingCooldownSec) })
                : t('social.dongfu.relocateBtn')}
            </button>
          </div>
        </div>
      </div>

      <div className="party-card">
        <h4>{t('social.dongfu.rulesTitle')}</h4>
        <ul className="dongfu-rules-list">
          <li>{t('social.dongfu.ruleAnchorSync')}</li>
          <li>{t('social.dongfu.ruleBuildingStack')}</li>
          <li>{t('social.dongfu.ruleLingtianPriority')}</li>
        </ul>
      </div>

      <DongfuRenameModal
        currentName={own.name}
        onClose={() => setRenameOpen(false)}
        onSubmit={name => {
          act('rename', { name })
          setRenameOpen(false)
        }}
        open={renameOpen}
        pending={pending}
      />

      <ConfirmDialog
        description={t('social.dongfu.relocateConfirmDesc', {
          name: currentNodeName,
          cost: formatInteger(RELOCATE_SPIRIT_STONE_COST),
        })}
        onClose={() => setRelocateConfirmOpen(false)}
        onConfirm={() => {
          act('relocate', { anchorNodeId: currentNodeId })
        }}
        open={relocateConfirmOpen}
        title={t('social.dongfu.relocateConfirmTitle')}
      />
    </>
  )
})

/** 未开辟洞府引导与开辟表单。 */
const DongfuCreateView = memo(function DongfuCreateView({
  playerName,
  currentNodeId,
  currentNodeName,
  publicLocation,
  spiritStoneAmount,
  refinedIronAmount,
}: {
  playerName: string
  currentNodeId: string
  currentNodeName: string
  publicLocation: boolean
  spiritStoneAmount: number
  refinedIronAmount: number
}): React.JSX.Element {
  const t = useT()
  const pending = useDongfuStore(state => state.pending)
  const act = useDongfuStore(state => state.act)
  const [nameInput, setNameInput] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)

  const defaultName = useMemo(
    () => t('social.dongfu.defaultNamePattern', { name: playerName || t('social.dongfu.defaultPlayerFallback') }).slice(0, 12),
    [playerName, t],
  )
  const effectiveName = nameInput.trim() || defaultName
  const nameValid = nameInput.trim().length === 0 || (nameInput.trim().length >= 2 && nameInput.trim().length <= 12)
  const hasEnoughStones = spiritStoneAmount >= CREATE_SPIRIT_STONE_COST
  const hasEnoughIron = refinedIronAmount >= CREATE_REFINED_IRON_COST
  const canCreate = !pending && publicLocation && nameValid && hasEnoughStones && hasEnoughIron

  return (
    <>
      <div className="party-card">
        <h3>{t('social.dongfu.createHeading')}</h3>
        <p className="zongmen-intro">{t('social.dongfu.createDesc')}</p>

        <div className="zongmen-modal-costs">
          <p className="party-card-desc">
            <span className="zongmen-cost-label">{t('social.dongfu.createCostLabel')}</span>
            <ItemReference amount={CREATE_SPIRIT_STONE_COST} itemId="currency.spirit-stone" />
            {' '}
            <ItemReference amount={CREATE_REFINED_IRON_COST} itemId="item.refined-iron" />
          </p>
          <p className="party-card-desc">
            <span className="zongmen-cost-label">{t('social.dongfu.ownedMaterialsLabel')}</span>
            <span className={hasEnoughStones ? '' : 'is-warning'}>
              {t('social.dongfu.ownedSpiritStone', { amount: formatInteger(spiritStoneAmount) })}
            </span>
            {' · '}
            <span className={hasEnoughIron ? '' : 'is-warning'}>
              {t('social.dongfu.ownedRefinedIron', { amount: formatInteger(refinedIronAmount) })}
            </span>
          </p>
          <p className={`party-card-desc${publicLocation ? '' : ' is-warning'}`}>
            <span className="zongmen-cost-label">{t('social.dongfu.anchorLabel')}</span>
            <strong>{publicLocation ? currentNodeName : t('social.dongfu.needPublicNode')}</strong>
          </p>
        </div>

        <form
          className="dongfu-create-form"
          onSubmit={event => {
            event.preventDefault()
            if (!canCreate) return
            setConfirmOpen(true)
          }}
        >
          <label>
            <span>{t('social.dongfu.nameLabel')}</span>
            <input
              maxLength={12}
              onChange={event => setNameInput(event.target.value)}
              placeholder={t('social.dongfu.createNamePlaceholder', { defaultName })}
              value={nameInput}
            />
          </label>
          <p className="party-card-desc">{t('social.dongfu.nameRuleHint')}</p>
          <div className="zongmen-actions">
            <button className="confirm-primary" disabled={!canCreate} type="submit">
              {t('social.dongfu.createBtn')}
            </button>
          </div>
        </form>
      </div>

      <div className="party-card">
        <h4>{t('social.dongfu.rulesTitle')}</h4>
        <ul className="dongfu-rules-list">
          <li>{t('social.dongfu.ruleAnchorSync')}</li>
          <li>{t('social.dongfu.ruleBuildingStack')}</li>
          <li>{t('social.dongfu.ruleLingtianPriority')}</li>
        </ul>
      </div>

      <ConfirmDialog
        description={t('social.dongfu.createConfirmDesc', {
          name: effectiveName,
          location: currentNodeName,
        })}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          act('create', {
            anchorNodeId: currentNodeId,
            ...(nameInput.trim() ? { name: nameInput.trim() } : {}),
          })
        }}
        open={confirmOpen}
        title={t('social.dongfu.createConfirmTitle')}
      />
    </>
  )
})

/** 同道 -> 洞府子页：个人私有洞府开辟、改名、搬迁与快捷入口。 */
export const DongfuPage = memo(function DongfuPage(): React.JSX.Element {
  const t = useT()
  const own = useDongfuStore(state => state.dongfu)
  const error = useDongfuStore(state => state.error)
  const refresh = useDongfuStore(state => state.refresh)
  const maps = useGameStore(state => state.maps)
  const playerName = useGameStore(state => state.name)
  const currentNodeId = useGameStore(state => state.world.nodeId ?? '')
  const currentAnchorNodeId = useGameStore(state => state.world.anchorNodeId ?? null)
  const worldEdgeId = useGameStore(state => state.world.edgeId)
  const spiritStoneAmount = useGameStore(state =>
    state.inventory.reduce((sum, item) => (item.itemId === 'currency.spirit-stone' ? sum + item.amount : sum), 0),
  )
  const refinedIronAmount = useGameStore(state =>
    state.inventory.reduce((sum, item) => (item.itemId === 'item.refined-iron' ? sum + item.amount : sum), 0),
  )

  useEffect(() => {
    void refresh({ silent: own !== null })
  }, [refresh])

  const nodeMap = useMemo(() => new Map(maps.flatMap(m => m.nodes.map(n => [n.nodeId, n]))), [maps])
  const currentNode = nodeMap.get(currentNodeId)
  const publicLocation = Boolean(currentNode && !worldEdgeId && !isResidenceNodeId(currentNodeId) && !currentNode.hidden)
  const locationName = (id: string) => resolveLocalizedEntityName(t, 'location', id, nodeMap.get(id)?.name)
  const currentNodeName = currentNode ? locationName(currentNodeId) : ''

  return (
    <div className="zongmen-page dongfu-page">
      {error && (
        <div className="zongmen-error" role="alert">
          <span>{error}</span>
          <button onClick={() => void refresh()} type="button">{t('social.zongmen.refresh')}</button>
        </div>
      )}
      {own ? (
        <DongfuOwnedView
          currentAnchorNodeId={currentAnchorNodeId}
          currentNodeId={currentNodeId}
          currentNodeName={currentNodeName}
          locationName={locationName}
          own={own}
          publicLocation={publicLocation}
          spiritStoneAmount={spiritStoneAmount}
        />
      ) : (
        <DongfuCreateView
          currentNodeId={currentNodeId}
          currentNodeName={currentNodeName}
          playerName={playerName}
          publicLocation={publicLocation}
          refinedIronAmount={refinedIronAmount}
          spiritStoneAmount={spiritStoneAmount}
        />
      )}
    </div>
  )
})
