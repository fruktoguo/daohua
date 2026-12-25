import { equipmentStatWeight, rankedStatAt } from '../game/equipmentStatOrder'
import { findEquipmentInCatalog } from '../game/ids'
import type { CombatEquipmentDefinition, EquippedItem } from '../game/types'

interface OrderDraft {
  order: string[]
  selected: number | null
}

/** 点击首项选中，重复点取消；拖放始终使用拖动源，不沿用此前的点选。 */
export function editStatOrder(draft: OrderDraft, action: { target: number; source?: number }): OrderDraft {
  const source = action.source ?? draft.selected
  const target = action.target
  if (source === null) return { order: draft.order, selected: target }
  if (source === target) return { order: draft.order, selected: null }
  const order = [...draft.order]
  order[source] = draft.order[target]
  order[target] = draft.order[source]
  return { order, selected: null }
}

/** 仅预览炼化部分，具名属性不随顺位调整。 */
export function previewStatOrder(order: readonly string[], worn: readonly EquippedItem[], catalog: readonly CombatEquipmentDefinition[]) {
  const rows = order.map(() => ({ flat: 0, ratio: 0, sources: [] as (EquippedItem & ReturnType<typeof rankedStatAt>)[] }))
  for (const item of worn) {
    const def = findEquipmentInCatalog(catalog, item.itemId)
    if (!def) continue
    const scale = Math.pow(1.05, item.enhancementLevel)
    order.forEach((key, i) => {
      const raw = rankedStatAt(def, i)
      if (!raw.flat && !raw.ratio) return
      const flat = raw.flat * equipmentStatWeight(key) * scale
      const ratio = raw.ratio * scale
      rows[i].flat += flat
      rows[i].ratio += ratio
      rows[i].sources.push({ ...item, flat, ratio, universal: raw.universal })
    })
  }
  return rows
}
