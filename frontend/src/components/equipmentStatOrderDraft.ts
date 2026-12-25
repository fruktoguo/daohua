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
