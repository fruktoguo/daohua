import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [output] } = await build({
  entryPoints: ['frontend/src/game/traitCatalog.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  logLevel: 'error',
})
const {
  readTraitCatalog,
  filterAwakeningTraits,
  resolveAwakeningCandidates,
  displayTraitDefinition,
  normalizeTraitTagFilter,
  matchesTraitTags,
  traitSecondaryTagLabel,
} =
  await import(`data:text/javascript;base64,${Buffer.from(output.text).toString('base64')}`)

const entry = (traitId, mainTagIds, secondaryTagIds = ['untested-tag']) => ({
  traitId,
  name: '验收特质',
  description: '锻造时悟得新法',
  quality: 4,
  cost: 7,
  mainTagIds,
  secondaryTagIds,
})
const payload = {
  revision: 'a'.repeat(64),
  maxBatchQuantity: 100,
  mainTagIds: ['physical', 'spell', 'survival', 'qimen', 'mishu', 'technique'],
  secondaryTags: [{ id: 'untested-tag', name: '试验副标签' }],
  traits: [entry('trait.preview-physical', ['physical']), entry('trait.preview-hybrid', ['spell', 'physical'])],
}

test('定向预览从目录合并候选，不重复计数或把无候选选择改成全池', () => {
  const catalog = readTraitCatalog(payload)
  assert.deepEqual(catalog.activeMainTagIds, ['physical', 'spell'])
  assert.equal(resolveAwakeningCandidates(catalog, [])?.length, 2)
  assert.equal(resolveAwakeningCandidates(catalog, ['spell', 'physical'])?.length, 2)
  assert.equal(resolveAwakeningCandidates(catalog, ['spell'])?.length, 1)
  assert.equal(resolveAwakeningCandidates(catalog, ['technique']), null)
  assert.equal(resolveAwakeningCandidates(catalog, ['physical', 'technique']), null)
  assert.throws(() => readTraitCatalog({ ...payload, traits: [entry('trait.empty', [])] }), /INVALID_SHAPE/)
})

test('首个技艺和新副标签不依赖前端静态定义即可进入候选、结果及详情', () => {
  const added = entry('trait.future-crafting', ['technique'])
  const catalog = readTraitCatalog({ ...payload, traits: [...payload.traits, added] })
  assert.deepEqual(catalog.activeMainTagIds, ['physical', 'spell', 'technique'])
  const [candidate] = resolveAwakeningCandidates(catalog, ['technique'])
  assert.equal(candidate.id, added.traitId)
  assert.equal(displayTraitDefinition(null, added.traitId), undefined)
  const shown = displayTraitDefinition(catalog, candidate.id)
  assert.equal(shown, candidate)
  assert.deepEqual(
    [shown.name, shown.quality, shown.cost, shown.description, shown.mainTagIds, shown.secondaryTagIds],
    [added.name, added.quality, added.cost, added.description, added.mainTagIds, added.secondaryTagIds],
  )
  assert.equal(traitSecondaryTagLabel(key => key, catalog.secondaryTags[0]), '试验副标签')
  assert.equal(traitSecondaryTagLabel(() => 'New Tag', catalog.secondaryTags[0]), 'New Tag')
})

test('主副标签筛选按 AND 联合匹配并在目录缺席或标签失效时回退全部', () => {
  const catalog = readTraitCatalog({
    ...payload,
    secondaryTags: [
      { id: 'untested-tag', name: '试验副标签' },
      { id: 'extra-tag', name: '附加副标签' },
    ],
    traits: [
      entry('trait.preview-physical', ['physical'], ['untested-tag']),
      entry('trait.preview-hybrid', ['spell', 'physical'], ['extra-tag']),
    ],
  })

  // 未加载目录时一律回退 all，且对缺少标签的静态元数据放行
  assert.deepEqual(normalizeTraitTagFilter(null, 'physical', 'untested-tag'), { mainTag: 'all', secondaryTag: 'all' })
  assert.equal(matchesTraitTags({}, 'all', 'all'), true)
  assert.equal(matchesTraitTags({}, 'physical', 'all'), false)

  // 有效标签保留，失效标签自动回退 all
  assert.deepEqual(normalizeTraitTagFilter(catalog, 'physical', 'extra-tag'), { mainTag: 'physical', secondaryTag: 'extra-tag' })
  assert.deepEqual(normalizeTraitTagFilter(catalog, 'technique', 'missing-tag'), { mainTag: 'all', secondaryTag: 'all' })

  // 主副标签 AND 联合筛选
  const [physicalOnly, hybrid] = catalog.traits
  assert.equal(matchesTraitTags(physicalOnly, 'physical', 'untested-tag'), true)
  assert.equal(matchesTraitTags(physicalOnly, 'physical', 'extra-tag'), false)
  assert.equal(matchesTraitTags(hybrid, 'physical', 'extra-tag'), true)
  assert.equal(matchesTraitTags(hybrid, 'spell', 'extra-tag'), true)
  assert.equal(matchesTraitTags(hybrid, 'spell', 'untested-tag'), false)
})

test('觉醒石使用弹窗必须以 isAwakeningStone 激活 useTraitCatalog 订阅与重验，防止首次打开卡在加载态', async () => {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const src = await fs.readFile(path.resolve('frontend/src/components/InventoryItemCell.tsx'), 'utf8')
  assert.doesNotMatch(
    src,
    /useTraitCatalog\(\s*false\b/,
    'ItemQuantityDialog 不得传 useTraitCatalog(false)，否则使用 noopSubscribe 导致首次拉取特质目录完成后无法触发弹窗重绘',
  )
  assert.match(
    src,
    /useTraitCatalog\(\s*isAwakeningStone\s*,\s*true\s*\)/,
    '觉醒石弹窗须通过 useTraitCatalog(isAwakeningStone, true) 同步订阅状态并在打开时重验目录',
  )
})

test('自选觉醒同时限定主副标签、效果与觉醒状态，重置可重新选择全目录', () => {
  const { traits } = readTraitCatalog(payload)
  const levels = new Map([[traits[0].id, 1]])
  const filters = { mainTag: 'spell', secondaryTag: 'untested-tag', keyword: '锻造', state: 'locked' }
  assert.deepEqual(filterAwakeningTraits(traits, levels, filters), [traits[1]])
  for (const change of [{ secondaryTag: 'other' }, { keyword: '采集' }, { state: 'awakened' }]) {
    assert.deepEqual(filterAwakeningTraits(traits, levels, { ...filters, ...change }), [])
  }
  assert.deepEqual(filterAwakeningTraits(traits, levels, { mainTag: 'all', secondaryTag: 'all', keyword: '', state: 'all' }), traits)
})
