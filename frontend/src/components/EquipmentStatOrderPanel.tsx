import { useMemo, useReducer, useRef, useState } from 'react'
import { formatRankedBonus } from '../game/equipmentStatOrder'
import { ItemReference } from './ItemDisplay'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { editStatOrder, previewStatOrder } from './equipmentStatOrderDraft'
import { PartyLoadoutLock } from './PartyLoadoutLock'
import { StatGlyph } from './StatGlyph'
import '../styles/equipment-stat-order.css'

const stats: Record<string, [string, string]> = {
  physicalAttack: ['phys-atk', 'insight.base.physAtk'],
  spellAttack: ['spell-atk', 'insight.base.spellAtk'],
  physicalArmor: ['armor', 'insight.base.armor'],
  spellResistance: ['magic-res', 'insight.base.magicRes'],
  maxHitpoints: ['hp', 'insight.base.maxHp'],
  maxManapoints: ['mp', 'insight.base.maxMp'],
  accuracy: ['accuracy', 'insight.base.accuracy'],
  evasion: ['evasion', 'insight.base.evasion'],
  criticalChance: ['crit', 'insight.base.crit'],
  criticalAvoidance: ['crit-avoid', 'insight.base.critAvoid'],
  break: ['parry-break', 'insight.base.parryBreak'],
  parry: ['parry-resolve', 'insight.base.parryResolve'],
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
          const [glyph, label] = stats[key]
          return (
            <button key={index} type="button" disabled={disabled} draggable={!disabled}
              className={`insight-sub-tab-btn${selected === index ? ' active' : ''}`}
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
              <b>{String(index + 1).padStart(2, '0')}</b>
              <StatGlyph glyph={glyph} />
              {t(label)}
              {hasPreview && <small>{formatRankedBonus(preview[index].flat, preview[index].ratio) || '—'}</small>}
            </button>
          )
        })}
      </div>
      {!hasPreview ? <p>{t('insight.statOrder.empty')}</p> : (
        <details className="equipment-stat-preview">
          <summary>{t('insight.statOrder.preview')}</summary>
          {preview.map((row, index) => row.sources.length > 0 && (
            <details key={index}>
              <summary>{t('market.stat.ranked', { n: index + 1 })} · {t(stats[order[index]][1])} {formatRankedBonus(row.flat, row.ratio)}</summary>
              {row.sources.map(source => (
                <div key={source.itemId}>
                  <ItemReference itemId={source.itemId} enhancementLevel={source.enhancementLevel} disableActionMenu />
                  <span>{source.universal ? t('market.stat.universal') : t('market.stat.ranked', { n: index + 1 })}</span>
                  <strong>{formatRankedBonus(source.flat, source.ratio)}</strong>
                </div>
              ))}
            </details>
          ))}
        </details>
      )}
    </section>
  )
}
