import assert from 'node:assert/strict'
import test from 'node:test'
import { filterPickerItems, pickerCategories } from './itemPickerFilters.ts'

const items = [
  { key: '剑\u001f+2', category: '武器', searchText: '木剑 +2 灵力 attack' },
  { key: '石', category: '宝石', searchText: '灵石 灵力 attack +3' },
  { key: '剑\u001f+3', category: '武器', searchText: '木剑 +3 灵力 attack' },
]

test('按变体计数，分类和多词搜索取交集，保留原候选和顺序', () => {
  assert.deepEqual(pickerCategories(items, '全部'), [
    { value: '', label: '全部', count: '3' },
    { value: '武器', label: '武器', count: '2' },
    { value: '宝石', label: '宝石', count: '1' },
  ])
  assert.deepEqual(filterPickerItems(items, '武器', ' ATTACK  +3 '), [items[2]])
  assert.deepEqual(filterPickerItems(items, '', '灵力 木剑'), [items[0], items[2]])
  assert.deepEqual(filterPickerItems(items, '宝石', '木剑'), [])
  assert.deepEqual(filterPickerItems(items, '', ' '), items)
})
