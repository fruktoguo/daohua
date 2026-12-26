import { useMemo, useRef, useState } from 'react'
import type { EquippedItem } from '../game/types'
import { formatRankedBonus } from '../game/equipmentStatOrder'
import { ItemReference } from './ItemDisplay'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { editStatOrder, previewStatOrder } from './equipmentStatOrderDraft'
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

/** 顺位和穿戴均由调用方提供；只有内视提供保存操作。 */
export function EquipmentStatOrderEditor({ order, worn, disabled, onChange, action }: {
  order: string[]
  worn: readonly EquippedItem[]
  disabled?: boolean
  onChange: (order: string[]) => void
  action?: React.ReactNode
}) {
  const t = useT()
  const [selected, setSelected] = useState<number | null>(null)
  const dragging = useRef<number | null>(null)
  const catalog = useGameStore(s => s.equipment)
  const preview = useMemo(() => previewStatOrder(order, worn, catalog), [order, worn, catalog])
  const hasPreview = preview.some(row => row.sources.length)

  function edit(move: Parameters<typeof editStatOrder>[1]) {
    const next = editStatOrder({ order, selected }, move)
    setSelected(next.selected)
    if (next.order !== order) onChange(next.order)
  }

  return (
    <section className="equipment-stat-order" aria-label={t('insight.statOrder.title')}>
      <div className="equipment-stat-actions">
        <span>{t('insight.statOrder.hint')}</span>
        {action}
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
