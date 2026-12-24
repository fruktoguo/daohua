import test from 'node:test'
import assert from 'node:assert/strict'
import {
  _setCdnManifestForTest,
  applyCdnImageFallback,
  getLocalFallbackForCdnUrl,
  hasCdnAssetManifest,
  healCdnImageLoadState,
  isCdnAssetUrl,
  isCdnCircuitOpen,
  reportCdnAssetLoadFailure,
  reportCdnAssetLoadSuccess,
  resolveCdnAssetUrl,
  resolveGameAssetSource,
} from './cdnAssets.ts'
import { getAvatarCandidateUrls } from './avatarStore.ts'

test('cdnAssets: 开源默认无私有清单时零外部外链，全部自动走同源兜底', () => {
  _setCdnManifestForTest(null)
  assert.equal(hasCdnAssetManifest(), false)
  assert.equal(resolveCdnAssetUrl('avatar:player', '/avatars/player.webp'), undefined)
  assert.deepEqual(getAvatarCandidateUrls('player'), ['/avatars/player.webp'])

  const pair = resolveGameAssetSource('item:currency.spirit-stone', '/assets/spirit-stone.webp')
  assert.equal(pair.src, '/assets/spirit-stone.webp')
  assert.equal(pair.fallbackSrc, undefined)
  assert.equal(pair.isCdnHd, false)
})

test('cdnAssets: 注入私有 HD CDN 清单时优先采用 HD，单图失败记忆回退且连续失败触发熔断', () => {
  const manifest = {
    version: 1,
    entries: {
      'avatar:player': 'https://cdn.example.invalid/hd/player.webp',
      'item:item.a': 'https://cdn.example.invalid/hd/a.webp',
      'item:item.b': 'https://cdn.example.invalid/hd/b.webp',
      'item:item.c': 'https://cdn.example.invalid/hd/c.webp',
      'item:item.d': 'https://cdn.example.invalid/hd/d.webp',
      'item:item.e': 'https://cdn.example.invalid/hd/e.webp',
    },
  }
  _setCdnManifestForTest(manifest)
  try {
    assert.equal(hasCdnAssetManifest(), true)
    assert.equal(isCdnAssetUrl('https://cdn.example.invalid/hd/player.webp'), true)
    assert.deepEqual(
      getAvatarCandidateUrls('player'),
      ['https://cdn.example.invalid/hd/player.webp', '/avatars/player.webp'],
    )
    assert.equal(
      getLocalFallbackForCdnUrl('https://cdn.example.invalid/hd/player.webp'),
      '/avatars/player.webp',
    )

    // 原地切回同源且移除 data-hd-cdn，二次触发不死循环
    const fakeImg = {
      src: 'https://cdn.example.invalid/hd/player.webp',
      currentSrc: 'https://cdn.example.invalid/hd/player.webp',
      dataset: {},
      attrs: new Map([['src', 'https://cdn.example.invalid/hd/player.webp'], ['data-hd-cdn', 'true']]),
      getAttribute(k) { return this.attrs.get(k) ?? null },
      setAttribute(k, v) { this.attrs.set(k, String(v)) },
      removeAttribute(k) { this.attrs.delete(k) },
    }
    assert.equal(applyCdnImageFallback(fakeImg), true)
    assert.equal(fakeImg.src, '/avatars/player.webp')
    assert.equal(fakeImg.attrs.has('data-hd-cdn'), false)
    assert.equal(applyCdnImageFallback(fakeImg), false)

    // 失败过的单图后续直接走同源
    assert.deepEqual(getAvatarCandidateUrls('player'), ['/avatars/player.webp'])

    // 复用同一 <img> 实例切换 src 到物品 A 并再次失败时，仍能正常回退本地并计入熔断计数（第 2 次失败）
    assert.equal(
      resolveCdnAssetUrl('item:item.a', '/assets/a.webp'),
      'https://cdn.example.invalid/hd/a.webp',
    )
    fakeImg.src = 'https://cdn.example.invalid/hd/a.webp'
    fakeImg.currentSrc = 'https://cdn.example.invalid/hd/a.webp'
    fakeImg.attrs.set('src', 'https://cdn.example.invalid/hd/a.webp')
    fakeImg.attrs.set('data-hd-cdn', 'true')
    assert.equal(applyCdnImageFallback(fakeImg), true)
    assert.equal(fakeImg.src, '/assets/a.webp')
    assert.equal(fakeImg.attrs.has('data-hd-cdn'), false)
    assert.equal(isCdnCircuitOpen(), false)

    // 再累计 2 张不同图失败（连同 player、item.a 共 4 次）触发全局熔断，未试探的 item.e 立即跳过 CDN 直走同源
    const t0 = Date.now()
    reportCdnAssetLoadFailure('https://cdn.example.invalid/hd/b.webp', t0 + 10)
    assert.equal(isCdnCircuitOpen(t0 + 15), false)
    reportCdnAssetLoadFailure('https://cdn.example.invalid/hd/c.webp', t0 + 20)
    assert.equal(isCdnCircuitOpen(t0 + 25), true)
    assert.equal(resolveCdnAssetUrl('item:item.e', '/assets/e.webp'), undefined)

    // 5 分钟熔断冷却期内单图 load 不提前关闭熔断器
    reportCdnAssetLoadSuccess('https://cdn.example.invalid/hd/e.webp', t0 + 1_000)
    assert.equal(isCdnCircuitOpen(t0 + 1_000), true)
    assert.equal(resolveCdnAssetUrl('item:item.e', '/assets/e.webp'), undefined)

    // 满 5 分钟冷却期后熔断自动恢复，且复用 <img> 加载新 CDN 图成功后可自愈清理旧回退标记
    const afterCooldown = t0 + 5 * 60 * 1000 + 100
    assert.equal(isCdnCircuitOpen(afterCooldown), false)
    reportCdnAssetLoadSuccess('https://cdn.example.invalid/hd/e.webp', afterCooldown)
    assert.equal(isCdnCircuitOpen(), false)
    assert.equal(resolveCdnAssetUrl('item:item.e', '/assets/e.webp'), 'https://cdn.example.invalid/hd/e.webp')

    fakeImg.src = 'https://cdn.example.invalid/hd/e.webp'
    fakeImg.currentSrc = 'https://cdn.example.invalid/hd/e.webp'
    fakeImg.attrs.set('src', 'https://cdn.example.invalid/hd/e.webp')
    healCdnImageLoadState(fakeImg)
    assert.equal(fakeImg.dataset.cdnFallbackFrom, undefined)
    assert.equal(fakeImg.dataset.cdnFallbackTo, undefined)
    assert.equal(fakeImg.getAttribute('data-hd-cdn'), 'true')
  } finally {
    _setCdnManifestForTest(null)
  }
})

test('图集：无裁切能力时不展示整页；同页多个槽位报错只记一次故障', () => {
  const entries = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [
    `item:item.${i}`, `https://cdn.example.invalid/page.webp#dh-slot-${i}`,
  ]))
  _setCdnManifestForTest({ version: 1, entries })
  try {
    assert.equal(resolveCdnAssetUrl('item:item.0', '/local.webp'), undefined)
    for (const url of Object.values(entries)) reportCdnAssetLoadFailure(url)
    assert.equal(isCdnCircuitOpen(), false)
  } finally {
    _setCdnManifestForTest(null)
  }
})
