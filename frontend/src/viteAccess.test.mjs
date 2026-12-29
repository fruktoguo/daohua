import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { isFileLoadingAllowed, normalizePath, resolveConfig } from 'vite'
import { build } from 'esbuild'

async function staticModules(entryPoints) {
  const { metafile } = await build({
    entryPoints,
    outdir: 'dist',
    write: false,
    bundle: true,
    metafile: true,
    format: 'esm',
    packages: 'external',
    plugins: [{
      name: '只分析首屏静态依赖',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          if (args.kind === 'dynamic-import' || args.path.endsWith('.css')) return { external: true }
        })
      },
    }],
  })
  return Object.keys(metafile.inputs).map(normalizePath)
}

test('公共入口和运维页面的静态依赖不会带入玩家会话、战场或图片清单', async () => {
  const modules = await staticModules(['frontend/src/main.tsx', 'frontend/src/ops/OpsApp.tsx'])
  assert.ok(modules.some(path => path.endsWith('/network/versionManager.ts')))
  for (const path of modules) {
    assert.doesNotMatch(path, /\/(?:gameEntry\.ts|GameSession\.tsx|App\.tsx|game\/(?:gameStore|cdnAssets)\.ts|network\/(?:gameClient|account)\.ts|components\/CombatArena\.tsx)$/)
  }
})

test('登录入口保留会话恢复和连接页，未认证时不静态加载主界面与玩家功能', async () => {
  const modules = await staticModules(['frontend/src/gameEntry.ts'])
  for (const entry of ['GameSession.tsx', 'network/account.ts', 'components/LoginPage.tsx', 'components/ConnectingPage.tsx'])
    assert.ok(modules.some(path => path.endsWith('/' + entry)), entry)
  for (const path of modules)
    assert.doesNotMatch(path, /\/(?:App|components\/(?:CombatArena|MarketPage|RightSidebar|WorldMapPanel)|tutorial\/TutorialOverlay)\.tsx$/)
})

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
