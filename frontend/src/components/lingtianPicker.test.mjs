import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const sectionSource = readFileSync(new URL('./LingtianSlotsSection.tsx', import.meta.url), 'utf8')
const candidatePickerSource = readFileSync(new URL('./CandidatePicker.tsx', import.meta.url), 'utf8')
const zongmenCss = readFileSync(new URL('../styles/zongmen.css', import.meta.url), 'utf8')
const selectionGridCss = readFileSync(new URL('../styles/selection-grid.css', import.meta.url), 'utf8')

test('灵田开垦选种改用贴槽通用待选列表 CandidatePicker，不再使用自绘弹窗列表', () => {
  assert.match(sectionSource, /import \{ CandidatePicker, type CandidateOption \} from '\.\/CandidatePicker'/)
  const pickerMatch = sectionSource.match(/<CandidatePicker\b[\s\S]*?\/>/)
  assert.ok(pickerMatch, '应渲染 CandidatePicker 选种列表')
  const tag = pickerMatch[0]
  assert.match(tag, /allowEmpty=\{false\}/)
  assert.match(tag, /anchor=\{plantPicker\?\.anchor \?\? null\}/)
  assert.match(tag, /hint=\{t\('combat\.lingtian\.pickerRuleHint'/)
  assert.doesNotMatch(sectionSource, /lingtian-crop-list|lingtian-crop-option|lingtian-picker-modal/)
})

test('通用选种候选正确门控已种植与材料不足条目，并保留二次确认与槽位切换关闭', () => {
  assert.match(sectionSource, /const disabled = alreadyPlanted \|\| !enough/)
  assert.match(sectionSource, /current\?\.slotIndex === slotIndex \? null : \{ slotIndex, anchor: anchorEl \}/)
  assert.match(sectionSource, /gameClient\.sendCommand\('lingtian\.plant', \{ slotIndex: plantSlotIndex, itemId: pendingPlantCrop\.itemId \}\)/)
  assert.match(zongmenCss, /lingtian-slot-card/)
  assert.doesNotMatch(zongmenCss, /\.lingtian-crop-list|\.lingtian-crop-option/)
  assert.match(selectionGridCss, /\.lingtian-slot-card\.is-picking/)
})

test('CandidatePicker 支持可选规则提示 hint 且具备独立样式', () => {
  assert.match(candidatePickerSource, /hint\?: ReactNode/)
  assert.match(candidatePickerSource, /<p className="candidate-picker-hint">\{hint\}<\/p>/)
  assert.match(selectionGridCss, /\.candidate-picker-hint\s*\{/)
})
