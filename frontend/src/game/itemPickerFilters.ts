interface PickerItem {
  category: string
  searchText: string
}

/** 分类始终取完整候选，不随关键词变化消失或重排。数量按含强化变体的候选行计。 */
export function pickerCategories(items: readonly PickerItem[], all: string) {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item.category, (counts.get(item.category) ?? 0) + 1)
  return [
    { value: '', label: all, count: String(items.length) },
    ...Array.from(counts, ([label, count]) => ({ value: label, label, count: String(count) })),
  ]
}

/** 搜索索引在生成候选时已转小写。分类和各关键词取交集，不改变候选顺序及选取键。 */
export function filterPickerItems<T extends PickerItem>(items: readonly T[], category: string, query: string): readonly T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!category && !words.length) return items
  return items.filter(item => (!category || item.category === category)
    && words.every(word => item.searchText.includes(word)))
}
