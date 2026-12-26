import { useMemo, useReducer, useRef, useState } from 'react'
import { formatRankedBonus } from '../game/equipmentStatOrder'
import { ItemReference } from './ItemDisplay'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { editStatOrder, previewStatOrder } from './equipmentStatOrderDraft'
import { PartyLoadoutLock } from './PartyLoadoutLock'
import { EquipmentRank, rankTone } from './EquipmentRank'
import '../styles/equipment-stat-order.css'

const stats: Record<string, string> = {
  physicalAttack: 'insight.base.physAtk',
  spellAttack: 'insight.base.spellAtk',
  physicalArmor: 'insight.base.armor',
  spellResistance: 'insight.base.magicRes',
  maxHitpoints: 'insight.base.maxHp',
  maxManapoints: 'insight.base.maxMp',
  accuracy: 'insight.base.accuracy',
  evasion: 'insight.base.evasion',
  criticalChance: 'insight.base.crit',
  criticalAvoidance: 'insight.base.critAvoid',
  break: 'insight.base.parryBreak',
  parry: 'insight.base.parryResolve',
}

/** 仅切换角色或权威顺位变更时重建草稿，换装和经验推送不打断编辑。 */
export function EquipmentStatOrderPanel({ locked }: { locked: boolean }) {
  const saved = useGameStore(s => s.equipmentStatOrder)
  const playerId = useGameStore(s => s.playerId)
  return <OrderEditor key={`${playerId}:${saved.join(',')}`} saved={saved} locked={locked} />
}

function OrderEditor({ saved, locked }: { saved: string[]; locked: boolean }) {
  const t = useT()
  const [{ order, selected }, edit] = useReducer(editStatOrder, { order: saved, selected: null })
  const catalog = useGameStore(s => s.equipment)
  const worn = useGameStore(s => s.combat?.equipment)
  const preview = useMemo(() => previewStatOrder(order, worn ?? [], catalog), [order, worn, catalog])
  const hasPreview = preview.some(row => row.sources.length)
  const dragging = useRef<number | null>(null)
  const [saving, setSaving] = useState(false)
  const disabled = saving || locked
  const dirty = order.some((key, index) => key !== saved[index])

  function save() {
    setSaving(true)
    // 成功由权威快照更新，拒绝或断线则保留原草稿供重试。
    const sent = gameClient.sendCommand('equipment.stat_order', { equipmentStatOrder: order }, 0, () => setSaving(false))
    if (!sent) setSaving(false)
  }

  return (
    <section className="equipment-stat-order" aria-label={t('insight.statOrder.title')}>
      <PartyLoadoutLock />
      <div className="equipment-stat-actions">
        <span>{t('insight.statOrder.hint')}</span>
        <button type="button" disabled={disabled || !dirty} onClick={save}>{t('insight.statOrder.save')}</button>
      </div>
      <div className="equipment-stat-grid">
        {order.map((key, index) => {
          const label = stats[key]
          return (
            <button key={index} type="button" disabled={disabled} draggable={!disabled}
              className={`insight-sub-tab-btn pill-tone--${rankTone(index)}${selected === index ? ' active' : ''}`}
              aria-pressed={selected === index}
              onClick={() => edit({ target: index })}
              onDragStart={event => {
                dragging.current = index
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', t(label))
              }}
              onDragEnd={() => { dragging.current = null }}
              onDragOver={event => {
                if (!disabled && dragging.current !== null) event.preventDefault()
              }}
              onDrop={event => {
                event.preventDefault()
                if (!disabled && dragging.current !== null) edit({ source: dragging.current, target: index })
                dragging.current = null
              }}>
              <span className="compound-icon"><EquipmentRank rank={index} /></span>
              <span className="underlined-value">{t(label)}</span>
              {hasPreview && <small className="underlined-value">{formatRankedBonus(preview[index].flat, preview[index].ratio) || '—'}</small>}
            </button>
          )
        })}
      </div>
      {!hasPreview ? <p>{t('insight.statOrder.empty')}</p> : (
        <details className="equipment-stat-preview">
          <summary>{t('insight.statOrder.preview')}</summary>
          {preview.map((row, index) => row.sources.length > 0 && (
            <details key={index}>
              <summary className={`pill-tone--${rankTone(index)}`}>
                <span className="compound-icon"><EquipmentRank rank={index} /></span>
                <span className="underlined-value">{t(stats[order[index]])} {formatRankedBonus(row.flat, row.ratio)}</span>
              </summary>
              {row.sources.map(source => (
                <div key={source.itemId}>
                  <ItemReference itemId={source.itemId} enhancementLevel={source.enhancementLevel} disableActionMenu />
                  <strong className={`pill-tone--${rankTone(source.universal ? 'universal' : index)}`}>
                    <span className="compound-icon"><EquipmentRank rank={source.universal ? 'universal' : index} /></span>
                    <span className="underlined-value">{formatRankedBonus(source.flat, source.ratio)}</span>
                  </strong>
                </div>
              ))}
            </details>
          ))}
        </details>
      )}
    </section>
  )
}
