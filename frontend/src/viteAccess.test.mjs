import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { isFileLoadingAllowed, normalizePath, resolveConfig } from 'vite'

test('开发服务器只读取前端与确实引入的外部资源，不开放仓库根目录', async () => {
  const config = await resolveConfig({ root: resolve('frontend') }, 'serve')
  const allowed = path => isFileLoadingAllowed(config, normalizePath(resolve(path)))
  for (const path of [
    'frontend/src/main.tsx',
    'config/game-data/expected-attributes.json',
    'docs/design/战斗演武画廊/v2/engine/pixelfx-core.js',
    'docs/design/战斗演武画廊/v2/fx/19-feedback-and-monsters.js',
  ]) assert.equal(allowed(path), true, path)
  for (const path of ['data/private-ops/audits/example.md', 'docs/audits/example.md', 'src/Server/Program.cs'])
    assert.equal(allowed(path), false, path)
})
