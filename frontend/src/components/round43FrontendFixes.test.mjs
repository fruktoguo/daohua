import '../../test-loader.mjs'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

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

const tempBundle = path.join(tmpdir(), `daohua-round43-ui-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      export { ITEM_MAP, getOccupiedEquipmentCounts } from '../game/ids.ts'
      export { resolveLocalizedEntityName, resolveMapOrNodeTarget } from '../game/entityNames.ts'
      export { specToBuffEffects } from './ItemDisplay.tsx'
      export { meetsEquipmentRequirement } from '../game/equipmentRequirement.ts'
      export { mergeWornAndQueueOccupiedCounts, resolvePresetCandidateEquipment } from '../game/loadoutPresets.ts'
      export { getT, useI18nStore } from '../i18n/index.ts'
    `,
  },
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

after(() => {
  globalThis.fetch = prevFetch
  rmSync(tempBundle, { force: true })
})

const {
  ITEM_MAP,
  getOccupiedEquipmentCounts,
  resolveLocalizedEntityName,
  resolveMapOrNodeTarget,
  specToBuffEffects,
  meetsEquipmentRequirement,
  mergeWornAndQueueOccupiedCounts,
  resolvePresetCandidateEquipment,
  getT,
  useI18nStore,
} = await import(pathToFileURL(tempBundle).href)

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

test('GA-FIX-20261213-40: loadout.preset.save 成功/超限/拒绝条目 i18n 双语与通知解析', async () => {
  await useI18nStore.getState().setLocale('zh-CN')
  const tZh = getT()
  assert.equal(tZh('common.net.cmdSuccess.loadoutPresetSave'), '配装方案已保存。')
  assert.equal(tZh('common.net.cmdSuccess.loadoutPresetTooLarge'), '配装配置过大，请减少自定义释放条件。')
  assert.equal(
    tZh('common.net.cmdSuccess.loadoutPresetRejected', { items: '铁剑' }),
    '配装中含有不可选或互斥的条目：铁剑。',
  )

  await useI18nStore.getState().setLocale('en-US')
  const tEn = getT()
  assert.equal(tEn('common.net.cmdSuccess.loadoutPresetSave'), 'Loadout preset saved.')
  assert.equal(
    tEn('common.net.cmdSuccess.loadoutPresetTooLarge'),
    'Loadout preset is too large. Please reduce custom trigger conditions.',
  )
  await useI18nStore.getState().setLocale('zh-CN')

  const gcSrc = fs.readFileSync(new URL('../network/gameClient.ts', import.meta.url), 'utf8')
  assert.match(gcSrc, /'loadout\.preset\.save':\s*'common\.net\.cmdSuccess\.loadoutPresetSave'/)
  assert.match(gcSrc, /LOADOUT_PRESET_TOO_LARGE:\s*'common\.net\.cmdSuccess\.loadoutPresetTooLarge'/)
  assert.match(gcSrc, /loadoutPresetRejected/)
})

test('GA-FIX-20261213-41: item.ganwu/zhuji-pill 兜底、ability-buff:item/equipment 名称路由与 threatPoints 负值非减益判定', async () => {
  const ganwu = ITEM_MAP['item.ganwu']
  assert.ok(ganwu, 'ITEM_MAP 必须包含 item.ganwu')
  assert.equal(ganwu.isTradable, false)
  assert.match(ITEM_MAP['item.zhuji-pill'].description, /80%/)

  await useI18nStore.getState().setLocale('en-US')
  const tEn = getT()
  const itemBuffNameEn = resolveLocalizedEntityName(tEn, 'buff', 'ability-buff:item.zhuji-pill:caster0')
  assert.notEqual(itemBuffNameEn, 'ability-buff:item.zhuji-pill:caster0')
  assert.equal(itemBuffNameEn, tEn('game.item.item.zhuji-pill.label'))
  await useI18nStore.getState().setLocale('zh-CN')

  const threatDownEffects = specToBuffEffects({ threatPoints: -25 })
  assert.equal(
    threatDownEffects.some((ef) => ef.value < 0 && ef.channel !== 'threatPoints'),
    false,
    '仅降低仇恨值（threatPoints < 0）不应判定为减益',
  )
  const armorDownEffects = specToBuffEffects({ defensePostRatio: -0.2 })
  assert.equal(
    armorDownEffects.some((ef) => ef.value < 0 && ef.channel !== 'threatPoints'),
    true,
    '降低护甲等常规属性应判定为减益',
  )

  const simMarkupSrc = fs.readFileSync(new URL('../game/simulator/simulatorEventMarkup.ts', import.meta.url), 'utf8')
  assert.match(simMarkupSrc, /cleanId\.startsWith\('item\.'\)\s*\|\|\s*cleanId\.startsWith\('equipment\.'\)/)
  const tooltipSrc = fs.readFileSync(new URL('./EffectTooltip.tsx', import.meta.url), 'utf8')
  assert.match(tooltipSrc, /effect\.value < 0 && effect\.channel !== 'threatPoints'/)
})

test('GA-FIX-20261213-42: resolveMapOrNodeTarget 按首个已感知节点过滤地图跳转与隐藏未感知整图', () => {
  const maps = [
    {
      mapId: 'map.secret-valley',
      name: '幽谷',
      nodes: [
        { nodeId: 'node.hidden-1', name: '暗穴', minConsciousnessLevel: 50 },
        { nodeId: 'node.perceived-2', name: '谷口', minConsciousnessLevel: 10 },
      ],
    },
  ]
  const partialTarget = resolveMapOrNodeTarget(
    maps,
    'map.secret-valley',
    (node) => node.minConsciousnessLevel <= 20,
  )
  assert.ok(partialTarget)
  assert.equal(partialTarget.isPerceived, true)
  assert.equal(partialTarget.targetNodeId, 'node.perceived-2', '应跳过未感知首节点并落到首个已感知节点')

  const unperceivedTarget = resolveMapOrNodeTarget(
    maps,
    'map.secret-valley',
    (node) => node.minConsciousnessLevel <= 5,
  )
  assert.ok(unperceivedTarget)
  assert.equal(unperceivedTarget.isPerceived, false, '全图无任何已感知节点时整图应标记为未感知')
  assert.equal(unperceivedTarget.targetNodeId, null)

  for (const rel of ['./EntityReference.tsx', './ChatMessageContent.tsx', './GuideRichContent.tsx']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.match(src, /isWorldNodePerceived\(/)
  }
})

test('GA-FIX-20261213-43: 秘法工作台引用稳定队列锁快照与整数技艺等级透传', () => {
  const eqDef = {
    equipmentId: 'equipment.master-anvil',
    name: '宗师砧',
    slot: 'tool-enhancement',
    tier: 3,
    level: 10,
    techniqueBonus: { technique: 'enhancement', speedRatio: 0.1 },
  }
  assert.equal(meetsEquipmentRequirement(eqDef, 5, undefined, { enhancement: 9 }), false)
  assert.equal(meetsEquipmentRequirement(eqDef, 5, undefined, { enhancement: 10 }), true)

  const q1 = [{ entryId: 'e1', actionId: 'action.cultivate', progressSeconds: 1 }]
  const q2 = [{ entryId: 'e1', actionId: 'action.cultivate', progressSeconds: 2 }]
  const lock1 = getOccupiedEquipmentCounts(undefined, q1)
  const lock2 = getOccupiedEquipmentCounts(undefined, q2)
  assert.equal(Object.is(lock1, lock2), true, '非强化锁变动的常规队列进度帧应复用同一 Map 引用')

  const resolved = resolvePresetCandidateEquipment({
    preset: {
      equipment: [{ slot: 'tool-enhancement', itemId: 'equipment.master-anvil', enhancementLevel: 0 }],
    },
    currentEquipment: [],
    equipmentCatalog: [eqDef],
    inventory: [{ itemId: 'equipment.master-anvil', amount: 1, variant: null }],
    queueLockedCounts: new Map([['equipment.master-anvil#0', 0]]),
    realmLevel: 5,
    techniqueLevels: { enhancement: 10 },
  })
  assert.equal(resolved.length, 1)
  const merged = mergeWornAndQueueOccupiedCounts(resolved, new Map([['equipment.master-anvil#0', 1]]))
  assert.equal(merged.get('equipment.master-anvil#0'), 2)

  for (const rel of ['./EnhancementPage.tsx', './SecretArtOperations.tsx']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.match(src, /mergeWornAndQueueOccupiedCounts\(/)
    assert.match(src, /presetTechLevelsSig/)
  }
})

test('GA-FIX-20261213-44 / 45 / 46: 商店切号竞态防护、同道/模拟器/登录键盘无障碍与亮色主题 >=4.5:1 对比度', () => {
  const shopSrc = fs.readFileSync(new URL('./ShopPage.tsx', import.meta.url), 'utf8')
  assert.match(shopSrc, /export const ShopPage = memo\(/)
  assert.match(shopSrc, /loadSeqRef/)
  assert.match(shopSrc, /lastPlayerIdRef/)
  assert.match(shopSrc, /role="alert"[^>]*>\{error\}</)

  const socialSrc = fs.readFileSync(new URL('./SocialPage.tsx', import.meta.url), 'utf8')
  assert.match(socialSrc, /event\.target !== event\.currentTarget \|\| isImeComposingKeyEvent\(event\.nativeEvent\)/)
  assert.match(socialSrc, /if \(!myPlayerId \|\| connection !== 'online'\) return/)
  assert.match(socialSrc, /prevPartyIdRef/)

  const simModalSrc = fs.readFileSync(new URL('./simulator/CombatSimulatorModal.tsx', import.meta.url), 'utf8')
  assert.match(simModalSrc, /e\.target !== e\.currentTarget \|\| isImeComposingKeyEvent\(e\.nativeEvent\)/)
  assert.match(simModalSrc, /className="sim-tab-close"/s)
  assert.match(simModalSrc, /aria-label=\{`\$\{t\('combat\.simulator\.remove'\)\}/)

  const loginSrc = fs.readFileSync(new URL('./LoginPage.tsx', import.meta.url), 'utf8')
  assert.match(loginSrc, /e\.target !== e\.currentTarget \|\| isImeComposingKeyEvent\(e\.nativeEvent\)/)
  assert.match(loginSrc, /aria-label=\{`\$\{t\('app\.login\.removeSavedTitle'\)\}/)

  const bgLight = hexToRgb('#f1ecdc')
  const bgRaised = hexToRgb('#e4dbc4')

  // 1) expedition.css: .building-corner-badge.is-constructing (#853d05 on rgba(245, 158, 11, 0.12))
  const expCss = fs.readFileSync(new URL('../styles/expedition.css', import.meta.url), 'utf8')
  assert.match(expCss, /color:\s*#853d05/)
  const constructBg = blendRgba([245, 158, 11, 0.12], bgRaised)
  assert.ok(contrastRatio(hexToRgb('#853d05'), constructBg) >= 4.5)

  // 2) queue-location-picker.css: .qlp-node-current-tag (#145a40 on rgba(34, 134, 98, 0.1))
  const qlpCss = fs.readFileSync(new URL('../styles/queue-location-picker.css', import.meta.url), 'utf8')
  assert.match(qlpCss, /color:\s*#145a40/)
  const qlpTagBg = blendRgba([34, 134, 98, 0.1], bgRaised)
  assert.ok(contrastRatio(hexToRgb('#145a40'), qlpTagBg) >= 4.5)

  // 3) theme.css: .guide-share-btn / .chat-guide-badge / .chat-guide-price (#66430c) & .chat-guide-free (#176043)
  const themeCss = fs.readFileSync(new URL('../styles/theme.css', import.meta.url), 'utf8')
  assert.match(themeCss, /:root\[data-theme="light"\] \.guide-share-btn\s*\{[^}]*color:\s*#66430c/s)
  assert.match(themeCss, /:root\[data-theme="light"\] \.chat-guide-badge\s*\{[^}]*color:\s*#66430c/s)
  assert.match(themeCss, /:root\[data-theme="light"\] \.chat-guide-price\s*\{[^}]*color:\s*#66430c/s)
  const shareBtnBg = blendRgba([154, 109, 32, 0.09], bgRaised)
  const badgeBg = blendRgba([154, 109, 32, 0.14], blendRgba([154, 109, 32, 0.08], bgLight))
  const freeBg = blendRgba([23, 96, 67, 0.12], blendRgba([154, 109, 32, 0.08], bgLight))
  assert.ok(contrastRatio(hexToRgb('#66430c'), shareBtnBg) >= 4.5)
  assert.ok(contrastRatio(hexToRgb('#66430c'), badgeBg) >= 4.5)
  assert.ok(contrastRatio(hexToRgb('#176043'), freeBg) >= 4.5)
})
