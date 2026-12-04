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
const { readTraitCatalog, resolveAwakeningCandidates, displayTraitDefinition, traitSecondaryTagLabel } =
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
