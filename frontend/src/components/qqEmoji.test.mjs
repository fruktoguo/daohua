import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// 执行真实组件的来源切换，仅替代 React 提交与图片租约传输。
async function buildQqEmojiBundle(manifestOverride = null) {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL('./QqEmoji.tsx', import.meta.url))],
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    write: false,
    plugins: [{
      name: 'qq-emoji-source-test',
      setup(b) {
        b.onResolve({ filter: /^(react(?:\/jsx-runtime)?|\.\/useChatImageLease)$/ }, ({ path }) => ({ path, namespace: 'emoji-fixture' }))
        b.onLoad({ filter: /.*/, namespace: 'emoji-fixture' }, ({ path }) => ({
          contents: path === 'react'
            ? 'export const memo = value => value; export const useState = initial => globalThis.qqEmojiFixture.useState(initial)'
            : path === 'react/jsx-runtime'
              ? 'export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx'
              : 'export const useChatImageGeneration = () => 0; export const useChatImageSource = url => globalThis.qqEmojiFixture.acquire(url)',
        }))
        if (manifestOverride) {
          b.onResolve({ filter: /^\.\/cdnImpl(\.ts)?$/ }, ({ importer }) => (
            importer.replace(/\\/g, '/').endsWith('/src/private/cdnManifest.ts')
              ? { path: 'cdn-override', namespace: 'emoji-cdn' }
              : undefined
          ))
          b.onLoad({ filter: /.*/, namespace: 'emoji-cdn' }, () => ({
            contents: `export const CDN_ASSET_MANIFEST = ${JSON.stringify(manifestOverride)};`,
          }))
        }
      },
    }],
  })
  return import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`)
}

test('开源无私有 CDN 清单时，内置表情只按需取同源图，不请求外部 CDN', async t => {
  let source
  const requests = []
  globalThis.qqEmojiFixture = {
    useState(initial) {
      source ??= initial
      return [source, next => { source = next }]
    },
    acquire(url) { if (url) requests.push(url); return url },
  }
  t.after(() => { delete globalThis.qqEmojiFixture })
  const { QqEmoji } = await buildQqEmojiBundle(null)
  assert.deepEqual(requests, [], '加载组件模块不得预取表情')
  const entry = QqEmoji({ name: '微笑' })
  const render = () => entry.type(entry.props)
  const local = render().props.children
  assert.equal(local.props.src, '/emotes/s14.gif')
  assert.deepEqual(requests, ['/emotes/s14.gif'])
  local.props.onError()
  assert.equal(render().props.children.join(''), '[微笑]')
  assert.equal(requests.length, 1, '开源口径失败后直接回退文本，不得请求外部 CDN')
})

test('挂载私有 CDN 清单时，内置表情优先取 CDN，失败自动回退同源，双源失败后停止请求', async t => {
  let source
  const requests = []
  globalThis.qqEmojiFixture = {
    useState(initial) {
      source ??= initial
      return [source, next => { source = next }]
    },
    acquire(url) { if (url) requests.push(url); return url },
  }
  t.after(() => { delete globalThis.qqEmojiFixture })
  const { QqEmoji } = await buildQqEmojiBundle({
    version: 1,
    entries: { 'emote:14': 'https://cdn.example.invalid/emotes/s14.gif' },
  })
  assert.deepEqual(requests, [], '加载组件模块不得预取表情')
  const entry = QqEmoji({ name: '微笑' })
  const render = () => entry.type(entry.props)
  const cdn = render().props.children
  assert.equal(cdn.props.src, 'https://cdn.example.invalid/emotes/s14.gif')
  assert.deepEqual(requests, ['https://cdn.example.invalid/emotes/s14.gif'])
  cdn.props.onError()
  const local = render().props.children
  assert.equal(local.props.src, '/emotes/s14.gif')
  local.props.onError()
  assert.equal(render().props.children.join(''), '[微笑]')
  assert.equal(requests.length, 2, '双源失败后不得再次请求')
})
