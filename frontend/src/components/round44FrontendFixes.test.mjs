import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, stop as stopEsbuild } from 'esbuild'
import { buildSimulatorCatalogPayload } from '../../../scripts/gen-simulator-catalog.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')

globalThis.__emptyGlob = (patterns) => {
  if (Array.isArray(patterns) && patterns[0] === '/public/locales/*.csv') {
    return { '/public/locales/en-US.csv': '/locales/en-US.csv' }
  }
  return {}
}
const enUsCsvRaw = readFileSync(path.join(FRONTEND_ROOT, 'public', 'locales', 'en-US.csv'), 'utf8')
const prevFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/locales/en-US.csv')) {
    return { ok: true, status: 200, statusText: 'OK', text: async () => enUsCsvRaw }
  }
  if (typeof prevFetch === 'function') return prevFetch(url, init)
  throw new Error(`Unexpected fetch in test: ${url}`)
}

const tempBundle = path.join(tmpdir(), `daohua-round44-ui-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      import React from 'react'
      import { renderToStaticMarkup } from 'react-dom/server'
      export { React, renderToStaticMarkup }
      export { restoreToState } from '../game/simulator/engine/attributeResolver.ts'
      export { buildGameDataCatalog } from '../game/simulator/engine/catalog.ts'
      export { advanceCombatTo, decideInitialActions } from '../game/simulator/engine/combatEngine.ts'
      export { CombatEncounterState } from '../game/simulator/engine/combatModels.ts'
      export { buildActionParticipantSnapshot } from '../game/simulator/engine/partySessionEngine.ts'
      export {
        BATTLE_LIFETIME_SECONDS,
        BuffIds,
        CombatDamageKind,
        TraitIds,
        createCombatantStats,
      } from '../game/simulator/engine/rules.ts'
      export {
        applyCombatBuffsToCombatant,
        combatBuffsFromCombatant,
      } from '../game/simulator/engine/simulationState.ts'
      export { createDefaultProfile, runSimulation } from '../game/simulator/engine/simulatorRunner.ts'
      export { ITEM_MAP } from '../game/ids.ts'
      export { TRAIT_DEFINITIONS } from '../game/combatConstants.ts'
      export { compressAnimatedGif } from '../game/gifCompressor.ts'
      export {
        ChatImageUploadError,
        fetchImageBlobForCaching,
        formatChatImageRateLimitMessage,
        resolveChatImageUploadErrorMessage,
      } from '../game/chatImageUploadService.ts'
      export {
        _setCdnManifestForTest,
        isCdnAssetUrl,
        isCdnCircuitOpen,
        reportCdnAssetLoadFailure,
      } from '../game/cdnAssets.ts'
      export { getQqEmojiUrls } from '../game/qqEmojis.ts'
      export { QqEmoji } from './QqEmoji.tsx'
      export { TraitBarItem, TraitInfoCard } from './TraitBarItem.tsx'
      export { resolveBuffCard } from './EntityReference.tsx'
      export { resolveTriggerBuffName } from '../game/format.ts'
      export { formatDuelBattleRecord } from '../game/duelRecordFormatter.ts'
      export { formatSimulatorWorkerError } from './simulator/CombatSimulatorModal.tsx'
      export { getT, useI18nStore } from '../i18n/index.ts'
    `,
  },
  plugins: [
    {
      name: 'sync-stores-for-ssr-test',
      setup(b) {
        b.onResolve({ filter: /useTraitCatalog$/ }, ({ importer }) =>
          importer.endsWith('TraitBarItem.tsx') ? { path: 'useTraitCatalog-stub', namespace: 'test-stub' } : undefined)
        b.onLoad({ filter: /^useTraitCatalog-stub$/, namespace: 'test-stub' }, () => ({
          contents: 'export function useTraitCatalogValue() { return null }',
        }))
        b.onResolve({ filter: /useChatImageLease$/ }, () => ({
          path: 'useChatImageLease-stub',
          namespace: 'test-stub',
        }))
        b.onLoad({ filter: /^useChatImageLease-stub$/, namespace: 'test-stub' }, () => ({
          loader: 'ts',
          contents: `
            export function useChatImageGeneration(): number { return 1 }
            export function useChatImageSource(url: string | null): string | null { return url }
          `,
        }))
      },
    },
  ],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  outfile: tempBundle,
  logLevel: 'error',
  define: {
    'import.meta.env': '{"MODE":"test"}',
    'import.meta.glob': 'globalThis.__emptyGlob',
  },
  loader: {
    '.css': 'empty',
    '.webp': 'text',
    '.png': 'text',
    '.svg': 'text',
  },
})
await stopEsbuild()

const _trackedMessageChannels = []
const _OrigMessageChannel = globalThis.MessageChannel
if (typeof _OrigMessageChannel === 'function') {
  globalThis.MessageChannel = class TrackedMessageChannel extends _OrigMessageChannel {
    constructor() {
      super()
      this.port1?.unref?.()
      this.port2?.unref?.()
      _trackedMessageChannels.push(this)
    }
  }
}

after(() => {
  globalThis.fetch = prevFetch
  if (typeof _OrigMessageChannel === 'function') {
    globalThis.MessageChannel = _OrigMessageChannel
  }
  for (const ch of _trackedMessageChannels) {
    ch.port1?.close?.()
    ch.port2?.close?.()
  }
  rmSync(tempBundle, { force: true })
})

const {
  React,
  renderToStaticMarkup,
  restoreToState,
  buildGameDataCatalog,
  advanceCombatTo,
  decideInitialActions,
  CombatEncounterState,
  buildActionParticipantSnapshot,
  BATTLE_LIFETIME_SECONDS,
  BuffIds,
  CombatDamageKind,
  TraitIds,
  createCombatantStats,
  applyCombatBuffsToCombatant,
  combatBuffsFromCombatant,
  createDefaultProfile,
  runSimulation,
  TRAIT_DEFINITIONS,
  compressAnimatedGif,
  ChatImageUploadError,
  fetchImageBlobForCaching,
  formatChatImageRateLimitMessage,
  resolveChatImageUploadErrorMessage,
  _setCdnManifestForTest,
  isCdnAssetUrl,
  isCdnCircuitOpen,
  reportCdnAssetLoadFailure,
  getQqEmojiUrls,
  QqEmoji,
  TraitBarItem,
  TraitInfoCard,
  resolveBuffCard,
  resolveTriggerBuffName,
  formatDuelBattleRecord,
  formatSimulatorWorkerError,
  getT,
  useI18nStore,
} = await import(pathToFileURL(tempBundle).href)

const simPayload = buildSimulatorCatalogPayload()
const simCatalog = buildGameDataCatalog(simPayload)

function srgbToLinear(c) {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance([r, g, b]) {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function blendRgba([r, g, b, a], bg) {
  return [
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  ]
}

function contrastRatio(rgbA, rgbB) {
  const l1 = luminance(rgbA)
  const l2 = luminance(rgbB)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

test('Round 44.1: 双端模拟器 partySessionEngine / runDungeonSolo 进场剥离生机绽放残留且波次间卸除特质后于第 1 秒无伤害清空', () => {
  const firstDungeon = [...simCatalog.dungeons.values()][0]
  assert.ok(firstDungeon, '模拟器配表应包含至少一个追忆副本')

  const profile = createDefaultProfile(simCatalog)
  profile.realmLevel = 40
  profile.traitIds = [TraitIds.Shengjizhanfang, TraitIds.Cangfeng]
  profile.unlockedTraits = [
    { id: TraitIds.Shengjizhanfang, level: 1, exp: 0 },
    { id: TraitIds.Cangfeng, level: 1, exp: 0 },
  ]
  profile.abilitySlots = []
  profile.combatBuffCarry = [
    {
      buffId: BuffIds.Shengjizhanfang,
      remainingSeconds: 1800,
      stacks: 99_999,
      name: '生机绽放',
      missingHitpointsPerStack: 0,
    },
    {
      buffId: 'buff.test-carry-keep',
      remainingSeconds: 60,
      stacks: 3,
      name: '测试保留',
      missingHitpointsPerStack: 0,
    },
  ]

  const envNode = {
    nodeId: firstDungeon.nodeId,
    buildings: [],
    effects: { monsterWeakenRatio: 0 },
    usages: [],
  }
  const restored = restoreToState(profile, 0, firstDungeon.nodeId, envNode, simCatalog, 1_700_000_000)
  const snapshot = buildActionParticipantSnapshot(restored, simCatalog, 1_700_000_000n * 10_000_000n, false)
  assert.equal(
    snapshot.combatBuffs.some((b) => b.buffId === BuffIds.Shengjizhanfang),
    false,
    '组队/野外参战快照进场必须剥离残留的 buff.shengjizhanfang',
  )
  assert.equal(
    snapshot.combatBuffs.some((b) => b.buffId === 'buff.test-carry-keep' && b.stacks === 3),
    true,
    '进场快照不应误删常规合法跨战保留状态',
  )

  const soloResult = runSimulation(
    {
      formatVersion: profile.formatVersion,
      nodeId: firstDungeon.nodeId,
      dungeonId: firstDungeon.id,
      difficulty: 0,
      repeatCount: 1,
      durationSeconds: 30,
      seed: '2026121344',
      members: [profile],
      environment: {
        formatVersion: profile.formatVersion,
        gameDataFingerprint: simCatalog.fingerprint,
        capturedAtUnixSeconds: 1_700_000_000,
        nodes: [envNode],
      },
    },
    simCatalog,
  )
  const memberRes = soloResult.members[0]
  const leakedBurst = (memberRes.combatStats ?? []).some((u) =>
    (u.damageSources ?? []).some((s) => s.sourceKey === TraitIds.Shengjizhanfang && s.spell > 0),
  )
  assert.equal(
    leakedBurst,
    false,
    '单人追忆副本进本时必须清空存档携带的 buff.shengjizhanfang，不得在第 1 秒白嫖引爆伤害',
  )

  // 波次间卸除 trait.shengjizhanfang 后，跨波保留的 buff.shengjizhanfang 在第 2 波 1.0s 应静默清空且零伤害
  const baseStats = createCombatantStats(100_000, 0, 0, 100, 10_000, 0, CombatDamageKind.Physical, {
    spellAttack: 500,
    maxManapoints: 10_000,
  })
  const w1Hero = {
    stats: {
      ...baseStats,
      traits: [TraitIds.Shengjizhanfang],
      traitLevels: { [TraitIds.Shengjizhanfang]: 1 },
    },
    skills: [],
  }
  const foe = { stats: { ...baseStats, attackPower: 0, attackIntervalSeconds: 10 }, skills: [] }
  const w1 = CombatEncounterState.createSymmetric('r44-w1', 1n, [foe], [w1Hero])
  w1.sideB[0].buffs.push({
    buffId: BuffIds.Shengjizhanfang,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: 800,
    name: '生机绽放',
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: [],
    statRatios: null,
    sourceUnitId: null,
  })
  const carried = combatBuffsFromCombatant(w1.sideB[0], w1.elapsedSeconds)
  assert.equal(carried.some((b) => b.buffId === BuffIds.Shengjizhanfang && b.stacks === 800), true)

  const w2HeroUnequipped = {
    stats: {
      ...baseStats,
      traits: [],
      traitLevels: {},
    },
    skills: [],
  }
  const w2 = CombatEncounterState.createSymmetric('r44-w2', 2n, [foe], [w2HeroUnequipped])
  applyCombatBuffsToCombatant(carried, w2.sideB[0], 0)
  assert.equal(w2.sideB[0].buffStacks(BuffIds.Shengjizhanfang), 800)
  decideInitialActions(w2)

  const step1s = advanceCombatTo(w2, 1.0 + 1e-9)
  assert.equal(
    w2.sideB[0].buffStacks(BuffIds.Shengjizhanfang),
    0,
    '卸除生机绽放特质后，残留层数应在第 2 波 1.0s 整秒结算时被清理归零',
  )
  assert.equal(
    step1s.events.filter((e) => e.abilityId === TraitIds.Shengjizhanfang).length,
    0,
    '未装配生机绽放特质时不得引爆任何生机绽放伤害事件',
  )
  assert.equal(w2.sideA[0].hitpoints, w2.sideA[0].stats.maxHitpoints)
})

test('Round 44.2: gifCompressor 压缩完成与超限回退均将所有离屏 Canvas 宽高清零释放后备缓冲', async () => {
  const prevDoc = globalThis.document
  const prevDecoder = globalThis.ImageDecoder
  const createdCanvases = []
  let closedFrames = 0
  let decoderCloses = 0

  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      const canvas = {
        width: 0,
        height: 0,
        getContext(kind) {
          if (kind !== '2d') return null
          return {
            clearRect() {},
            drawImage() {},
            getImageData(_x, _y, w, h) {
              const data = new Uint8ClampedArray(w * h * 4)
              for (let i = 0; i < data.length; i += 4) {
                data[i] = 204
                data[i + 1] = 153
                data[i + 2] = 51
                data[i + 3] = 255
              }
              return { data, width: w, height: h }
            },
          }
        },
      }
      createdCanvases.push(canvas)
      return canvas
    },
  }

  globalThis.ImageDecoder = class FakeImageDecoder {
    constructor() {
      this.tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: 3 },
      }
    }
    async decode({ frameIndex }) {
      return {
        image: {
          displayWidth: 32,
          displayHeight: 32,
          duration: 80_000 + frameIndex * 10_000,
          close() {
            closedFrames++
          },
        },
      }
    }
    close() {
      decoderCloses++
    }
  }

  try {
    const bigInput = new Blob([new Uint8Array(400 * 1024)], { type: 'image/gif' })
    const compressed = await compressAnimatedGif(bigInput, 64 * 1024)
    assert.ok(compressed instanceof Blob, '有效多帧 GIF 应成功编码输出 Blob')
    assert.equal(compressed.type, 'image/gif')
    assert.ok(compressed.size > 0 && compressed.size <= 64 * 1024)
    assert.equal(closedFrames, 3)
    assert.equal(decoderCloses, 1)
    assert.ok(createdCanvases.length >= 4, '应创建逐帧离屏画布与缩放工作画布')
    for (const c of createdCanvases) {
      assert.equal(c.width, 0, '返回前必须将离屏 Canvas width 归零')
      assert.equal(c.height, 0, '返回前必须将离屏 Canvas height 归零')
    }

    createdCanvases.length = 0
    const impossible = await compressAnimatedGif(bigInput, 4)
    assert.equal(impossible, null)
    assert.ok(createdCanvases.length >= 4)
    for (const c of createdCanvases) {
      assert.equal(c.width, 0, '超限返回 null 分支同样必须将所有离屏 Canvas width 归零')
      assert.equal(c.height, 0, '超限返回 null 分支同样必须将所有离屏 Canvas height 归零')
    }
  } finally {
    globalThis.document = prevDoc
    globalThis.ImageDecoder = prevDecoder
  }
})

test('Round 44.3: en-US 传音图片上传限流提示零中文泄漏与 ChatEmojiPicker 自愈重传透传 forceReupload', async () => {
  await useI18nStore.getState().setLocale('en-US')
  try {
    const tEn = getT()
    const cases = [
      { window: 'minute', limit: 5, retryAfterSeconds: 42, detail: '每分钟最多上传 5 张图片，请 42 秒后再试' },
      { window: 'hour', limit: 30, retryAfterSeconds: 120, detail: '每小时最多上传 30 张图片' },
      { window: 'day', limit: 100, retryAfterSeconds: 3600, detail: '今日传音贴图额度已耗尽' },
      { window: 'burst', limit: 0, retryAfterSeconds: 15, detail: '操作过于频繁，请稍后再试' },
    ]
    for (const meta of cases) {
      const formatted = formatChatImageRateLimitMessage(tEn, meta)
      assert.ok(formatted.length > 0)
      assert.equal(
        /[\u4e00-\u9fff]/.test(formatted),
        false,
        `en-US 限流文案不得泄漏服务端中文 detail: ${formatted}`,
      )
      if (meta.limit > 0) {
        assert.ok(formatted.includes(String(meta.limit)), `应包含配额数值 ${meta.limit}: ${formatted}`)
      }
    }

    const rateErr = new ChatImageUploadError('CHAT_IMAGE_RATE_LIMITED', '上传频率过高，请稍后再试', {
      window: 'minute',
      limit: 6,
      retryAfterSeconds: 25,
      detail: '每分钟最多上传 6 张图片，请 25 秒后再试',
    })
    const errMsg = resolveChatImageUploadErrorMessage(rateErr, tEn)
    assert.equal(/[\u4e00-\u9fff]/.test(errMsg), false, `resolveChatImageUploadErrorMessage 不得泄漏中文: ${errMsg}`)
    assert.equal(errMsg, formatChatImageRateLimitMessage(tEn, rateErr))
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }

  const pickerSrc = fs.readFileSync(new URL('./ChatEmojiPicker.tsx', import.meta.url), 'utf8')
  assert.match(
    pickerSrc,
    /ensureStickerReadyForSend\(\s*item\.url,\s*blob\s*=>\s*uploadChatImage\(blob,\s*\{\s*mode:\s*'sticker',\s*forceReupload:\s*true\s*\}\)/s,
    'ChatEmojiPicker.handleStickerClick 自愈重传必须显式携带 { mode: "sticker", forceReupload: true }',
  )
})

test('Round 44.4: QqEmoji 在 CDN 熔断/单图失败重绘时自动降级 local 且 CDN URL 禁穿 /api/v1/chat/sticker-fetch', async () => {
  const manifest = {
    version: 1,
    entries: {
      'emote:14': 'https://cdn.example.invalid/emotes/s14.gif',
      'emote:13': 'https://cdn.example.invalid/emotes/s13.gif',
      'emote:20': 'https://cdn.example.invalid/emotes/s20.gif',
      'emote:3': 'https://cdn.example.invalid/emotes/s3.gif',
    },
  }
  _setCdnManifestForTest(manifest)
  const savedFetch = globalThis.fetch
  const savedAbortTimeout = AbortSignal.timeout
  AbortSignal.timeout = () => new AbortController().signal
  const requestedUrls = []
  globalThis.fetch = async (input, init) => {
    const urlStr = String(input)
    if (urlStr.endsWith('/locales/en-US.csv')) return savedFetch(input, init)
    requestedUrls.push(urlStr)
    throw new Error('Simulated CORS failure')
  }

  try {
    assert.equal(isCdnAssetUrl('https://cdn.example.invalid/emotes/s14.gif'), true)
    assert.equal(getQqEmojiUrls('14').cdnUrl, 'https://cdn.example.invalid/emotes/s14.gif')

    // 1) CDN URL 直连 CORS 失败时，fetchImageBlobForCaching 严禁回退服务端 /api/v1/chat/sticker-fetch 中继
    const cdnCacheRes = await fetchImageBlobForCaching('https://cdn.example.invalid/emotes/s14.gif', {
      allowServerProxy: true,
    })
    assert.equal(cdnCacheRes, null)
    assert.equal(requestedUrls.length, 1)
    assert.equal(
      requestedUrls.some((u) => u.includes('/api/v1/chat/sticker-fetch')),
      false,
      '内置静态 CDN 资源禁止穿透服务端 sticker-fetch 中继',
    )

    // 对照：普通第三方外链允许在直连失败后走 sticker-fetch 中继
    requestedUrls.length = 0
    await fetchImageBlobForCaching('https://thirdparty.example.invalid/custom.gif', {
      allowServerProxy: true,
    })
    assert.equal(
      requestedUrls.some((u) => u.includes('/api/v1/chat/sticker-fetch')),
      true,
      '非 CDN 第三方 HTTPS 贴图外链仍应保留 sticker-fetch 中继能力',
    )

    // 2) QqEmoji 在 CDN 正常时渲染 CDN 源；当全局熔断开启导致 cdnUrl 变为 undefined 时，重渲染无缝降级为同源 /emotes/s14.gif
    const htmlBefore = renderToStaticMarkup(React.createElement(QqEmoji, { name: '微笑' }))
    assert.match(htmlBefore, /src="https:\/\/cdn\.example\.invalid\/emotes\/s14\.gif"/)

    const t0 = Date.now()
    reportCdnAssetLoadFailure('https://cdn.example.invalid/emotes/s14.gif', t0)
    reportCdnAssetLoadFailure('https://cdn.example.invalid/emotes/s13.gif', t0 + 10)
    reportCdnAssetLoadFailure('https://cdn.example.invalid/emotes/s20.gif', t0 + 20)
    reportCdnAssetLoadFailure('https://cdn.example.invalid/emotes/s3.gif', t0 + 30)
    assert.equal(isCdnCircuitOpen(t0 + 50), true)
    assert.equal(getQqEmojiUrls('14').cdnUrl, null)

    const htmlAfter = renderToStaticMarkup(React.createElement(QqEmoji, { name: '微笑' }))
    assert.match(htmlAfter, /src="\/emotes\/s14\.gif"/, 'CDN 熔断后 QqEmoji 必须无缝回退同源 /emotes/s14.gif')

    const qqSrc = fs.readFileSync(new URL('./QqEmoji.tsx', import.meta.url), 'utf8')
    assert.match(
      qqSrc,
      /const effectiveSource = currentSource === 'cdn' && !cdnUrl \? 'local' : currentSource/,
      '已挂载 QqEmojiImage 在 currentSource==="cdn" 且熔断导致 !cdnUrl 时应在当帧派生回退为 local',
    )
  } finally {
    AbortSignal.timeout = savedAbortTimeout
    globalThis.fetch = savedFetch
    _setCdnManifestForTest(null)
  }
})

test('Round 44.5: 浅色主题 .chat-sticker-placeholder / .chat-sticker-error 满足 WCAG AA >= 4.5:1 且 TraitBarItem 具备键盘无障碍', () => {
  const themeCss = fs.readFileSync(new URL('../styles/theme.css', import.meta.url), 'utf8')
  assert.match(
    themeCss,
    /:root\[data-theme="light"\] \.chat-sticker-placeholder\s*\{[^}]*background:\s*rgba\(125,\s*82,\s*26,\s*0\.08\)[^}]*color:\s*var\(--text-dim\)/s,
  )
  assert.match(
    themeCss,
    /:root\[data-theme="light"\] \.chat-sticker-error\s*\{[^}]*background:\s*rgba\(180,\s*42,\s*52,\s*0\.12\)[^}]*color:\s*#961e2a/s,
  )

  const bgLight = hexToRgb('#f1ecdc')
  const bgRaised = hexToRgb('#e4dbc4')
  const textDim = hexToRgb('#584d3a')
  const errorColor = hexToRgb('#961e2a')

  for (const baseBg of [bgLight, bgRaised]) {
    const placeholderSurface = blendRgba([125, 82, 26, 0.08], baseBg)
    const errorSurface = blendRgba([180, 42, 52, 0.12], baseBg)
    const placeholderRatio = contrastRatio(textDim, placeholderSurface)
    const errorRatio = contrastRatio(errorColor, errorSurface)
    assert.ok(
      placeholderRatio >= 4.5,
      `浅色主题 .chat-sticker-placeholder 对比度必须 >= 4.5:1，实际 ${placeholderRatio.toFixed(2)}`,
    )
    assert.ok(
      errorRatio >= 4.5,
      `浅色主题 .chat-sticker-error 对比度必须 >= 4.5:1，实际 ${errorRatio.toFixed(2)}`,
    )
  }

  const sampleTrait = Object.values(TRAIT_DEFINITIONS)[0]
  assert.ok(sampleTrait)

  const armorCard = renderToStaticMarkup(React.createElement(TraitInfoCard, {
    def: TRAIT_DEFINITIONS['trait.shiyingzhuangjia'], level: 3,
  }))
  assert.match(armorCard, /class="value-capsule [^"]*">110%<\/span>/)

  const clickableHtml = renderToStaticMarkup(
    React.createElement(TraitBarItem, {
      def: sampleTrait,
      mode: 'insight',
      isEquipped: true,
      onToggleTrait: () => {},
    }),
  )
  assert.match(clickableHtml, /role="button"/)
  assert.match(clickableHtml, /tabindex="0"/)
  assert.match(clickableHtml, /aria-pressed="true"/)

  const disabledHtml = renderToStaticMarkup(
    React.createElement(TraitBarItem, {
      def: sampleTrait,
      mode: 'insight',
      disabled: true,
      onToggleTrait: () => {},
    }),
  )
  assert.match(disabledHtml, /role="button"/)
  assert.match(disabledHtml, /tabindex="-1"/)
  assert.match(disabledHtml, /aria-disabled="true"/)

  const readonlyHtml = renderToStaticMarkup(
    React.createElement(TraitBarItem, {
      def: sampleTrait,
      mode: 'codex',
      level: 1,
    }),
  )
  assert.doesNotMatch(readonlyHtml, /role="button"/)

  const traitSrc = fs.readFileSync(new URL('./TraitBarItem.tsx', import.meta.url), 'utf8')
  assert.match(traitSrc, /e\.nativeEvent\.isComposing \|\| e\.keyCode === 229/)
  assert.match(traitSrc, /if \(e\.target !== e\.currentTarget\) return/)
  assert.match(traitSrc, /e\.key === 'Enter' \|\| e\.key === ' '/)
})

test('Round 44.6: ability-buff:equipment.*（含 :caster0）双语名称/战报/悬浮副卡解析与 formatSimulatorWorkerError 中文裸 ID 净化', async () => {
  const eqId = 'equipment.cangwu-tianshu-staff'
  const eqDef = {
    equipmentId: eqId,
    name: '苍梧天枢杖',
    slot: 'weapon',
    tier: 3,
    level: 24,
  }
  const perCasterBuffId = `ability-buff:${eqId}:caster0`
  const baseBuffId = `ability-buff:${eqId}`

  const buildRecord = () => ({
    id: 'duel-r44-eq-buff',
    at: 1000,
    dur: 3.0,
    out: 1,
    tr: false,
    u: [
      { n: '甲修', ally: true },
      { n: '乙修', ally: false },
    ],
    defs: ['ability.basic-attack', perCasterBuffId],
    acts: [
      {
        t: 0.5,
        a: 0,
        k: 1,
        d: 0,
        fx: [{ s: 0, tg: 0, ek: 3, v: 1, df: 1 }],
      },
    ],
  })

  try {
    // 1) zh-CN 验证
    await useI18nStore.getState().setLocale('zh-CN')
    const tZh = getT()
    const expectedZhLabel = tZh(`game.item.${eqId}.label`)
    assert.notEqual(expectedZhLabel, `game.item.${eqId}.label`)

    assert.equal(resolveTriggerBuffName(perCasterBuffId), expectedZhLabel)

    const formattedZh = formatDuelBattleRecord(
      buildRecord(),
      { abilities: [], items: [], equipment: [eqDef], buffs: [], traits: {} },
      tZh,
    )
    const buffSegZh = formattedZh[0].segments.find((s) => s.type === 'reference' && s.kind === 'buff')
    assert.ok(buffSegZh, '战报应生成 buff 引用段')
    assert.equal(buffSegZh.id, baseBuffId)
    assert.equal(buffSegZh.label, expectedZhLabel)

    const cardZh = resolveBuffCard(perCasterBuffId, [], [], [], tZh, [eqDef])
    assert.ok(cardZh, 'resolveBuffCard 应成功解析 ability-buff:equipment.*:caster0')
    assert.equal(cardZh.subtitle, tZh('app.changelog.ref.buffSourceEquipment', { name: expectedZhLabel }))
    assert.equal(cardZh.title.includes('ability-buff:'), false)

    const workerErrEquipZh = formatSimulatorWorkerError(
      new Error(`SimulatorValidationError: 预演档案第 1 名成员装备了不存在的装备：${eqId}。`),
      tZh,
    )
    assert.equal(workerErrEquipZh.includes(eqId), false, `zh-CN 报错应将裸装备 ID 净化为中文名: ${workerErrEquipZh}`)
    assert.equal(workerErrEquipZh.includes(expectedZhLabel), true)

    const workerErrBuffZh = formatSimulatorWorkerError(
      new Error(`SimulatorValidationError: 触发条件引用了不存在的状态：${perCasterBuffId}。`),
      tZh,
    )
    assert.equal(
      workerErrBuffZh.includes('ability-buff:'),
      false,
      `zh-CN 报错应将 ability-buff:equipment.*:caster0 净化为可读中文名: ${workerErrBuffZh}`,
    )

    // 2) en-US 验证
    await useI18nStore.getState().setLocale('en-US')
    const tEn = getT()
    const expectedEnLabel = tEn(`game.item.${eqId}.label`)
    assert.notEqual(expectedEnLabel, `game.item.${eqId}.label`)
    assert.equal(/[\u4e00-\u9fff]/.test(expectedEnLabel), false)

    assert.equal(resolveTriggerBuffName(perCasterBuffId), expectedEnLabel)

    const formattedEn = formatDuelBattleRecord(
      buildRecord(),
      { abilities: [], items: [], equipment: [eqDef], buffs: [], traits: {} },
      tEn,
    )
    const buffSegEn = formattedEn[0].segments.find((s) => s.type === 'reference' && s.kind === 'buff')
    assert.ok(buffSegEn)
    assert.equal(buffSegEn.id, baseBuffId)
    assert.equal(buffSegEn.label, expectedEnLabel)

    const cardEn = resolveBuffCard(perCasterBuffId, [], [], [], tEn, [eqDef])
    assert.ok(cardEn)
    assert.equal(cardEn.subtitle, tEn('app.changelog.ref.buffSourceEquipment', { name: expectedEnLabel }))
    assert.equal(/[\u4e00-\u9fff]/.test(cardEn.title), false, `en-US 副卡标题不得残留中文: ${cardEn.title}`)
    assert.equal(/[\u4e00-\u9fff]/.test(cardEn.subtitle), false, `en-US 副卡副标题不得残留中文: ${cardEn.subtitle}`)

    const workerErrEquipEn = formatSimulatorWorkerError(
      new Error(`SimulatorValidationError: 预演档案第 1 名成员装备了不存在的装备：${eqId}。`),
      tEn,
    )
    assert.equal(workerErrEquipEn.includes(eqId), false)
    assert.equal(/[\u4e00-\u9fff]/.test(workerErrEquipEn), false)
    assert.equal(workerErrEquipEn.includes(expectedEnLabel), true)
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }
})
