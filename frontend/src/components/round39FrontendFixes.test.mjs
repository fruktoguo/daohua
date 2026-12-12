import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')

const { outputFiles: [simResultsBundle] } = await build({
  stdin: {
    resolveDir: __dirname,
    contents: `export { computeMemberValuation } from './simulator/SimulatorResults'`,
  },
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  banner: { js: 'const __emptyGlob = () => ({});' },
  define: {
    'import.meta.env': '{}',
    'import.meta.glob': '__emptyGlob',
  },
  logOverride: { 'empty-import-meta': 'silent' },
  write: false,
})
const simResultsMod = { exports: {} }
compileFunction(simResultsBundle.text, ['require', 'module', 'exports'])(
  createRequire(import.meta.url),
  simResultsMod,
  simResultsMod.exports,
)
const { computeMemberValuation } = simResultsMod.exports

const [
  { isImeComposingKeyEvent },
  { getT },
] = await Promise.all([
  import('./Modal.tsx'),
  import('../i18n/index.ts'),
])

test('GA-FIX-20261212-36 & 37: IME 组合态守卫、AutoUseSlotGroup 标量时钟键、挂机终端轮询门控与灯箱非被动滚轮/全屏挂载', () => {
  assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 27 }), false)
  assert.equal(isImeComposingKeyEvent({ isComposing: true, keyCode: 27 }), true)
  assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 229 }), true)

  const appSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/App.tsx'), 'utf8')
  const modalSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/Modal.tsx'), 'utf8')
  const popoverSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/FloatingPopover.tsx'), 'utf8')
  const insightSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/InsightPage.tsx'), 'utf8')
  const hgSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/HeavenGateModal.tsx'), 'utf8')
  const lightboxSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/ChatImageLightbox.tsx'), 'utf8')

  assert.ok(appSrc.includes('hasActiveContinuousSlot'), 'AutoUseSlotGroup 必须仅在存在激活持续消耗品时订阅队首标量时钟键')
  assert.ok(appSrc.includes('if (idleModeOpen) return'), '宗门 15s 轮询在挂机终端开启时必须静默暂停且不调用 reset()')
  assert.ok(
    appSrc.includes('activeController === currentController') && appSrc.includes('!currentController.signal.aborted'),
    '散修议价红点轮询必须绑定当次 currentController 消除可变引用竞态',
  )
  assert.ok(insightSrc.includes('{isHeavenGateModalOpen && ('), 'InsightPage 必须条件挂载 HeavenGateModal')
  assert.ok(hgSrc.includes('if (!open) return null') && hgSrc.includes('setConfirmAction(null)'), 'HeavenGateModal 关闭时必须短路渲染并复位拖拽与二次确认状态')
  assert.ok(modalSrc.includes('isImeComposingKeyEvent(event)'), 'Modal 全局栈 Esc 必须跳过 IME 组合态')
  assert.ok(
    popoverSrc.includes('const isOpen = !disabled && rawOpen') && popoverSrc.includes('if (disabled && nextOpen) return'),
    'FloatingPopover 在 disabled=true 时不得锁死收起路径',
  )
  assert.ok(
    lightboxSrc.includes("{ passive: false }") && lightboxSrc.includes("addEventListener('fullscreenchange'"),
    'ChatImageLightbox 必须使用原生非被动 wheel 监听并跟踪 fullscreenElement 门户挂载点',
  )
})

test('GA-FIX-20261212-38 & 40: 模拟器未定价强化装备保留 +N 变体、护盾/无显式ID技能状态悬浮卡与浅色主题对比度修复', () => {
  const valuation = computeMemberValuation(
    {
      assetDeltas: [
        { itemId: 'currency.spirit-stone', variant: '', quantity: 500 },
        { itemId: 'equipment.pogang-sword', variant: '', quantity: 1 },
        { itemId: 'equipment.pogang-sword', variant: '+12', quantity: 1 },
      ],
    },
    {},
  )
  assert.equal(valuation.known, 500)
  assert.equal(valuation.hasUnknown, true)
  assert.deepEqual(valuation.unknownAssets, [
    { key: 'equipment.pogang-sword', itemId: 'equipment.pogang-sword', enhancementLevel: undefined },
    { key: 'equipment.pogang-sword+12', itemId: 'equipment.pogang-sword', enhancementLevel: 12 },
  ])

  assert.equal(
    getT()('app.changelog.ref.shieldDesc'),
    '优先抵消所受直接伤害；波次结束时若未携带血气化盾则自动消散。',
  )

  const entityRefSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/EntityReference.tsx'), 'utf8')
  const hgCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/heaven-gate-artifact.css'), 'utf8')
  const themeCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/theme.css'), 'utf8')
  const playerCardSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/PlayerCardModal.tsx'), 'utf8')

  assert.ok(entityRefSrc.includes("if (buffId === 'status.shield')") && entityRefSrc.includes('ability-buff:${ability.abilityId}'))
  assert.ok(hgCss.includes('--hg-ink-light: #6b665e;') && hgCss.includes('--hg-metal: #85611e;'))
  assert.ok(themeCss.includes(':root[data-theme="light"] .enhancement-term'))
  assert.ok(playerCardSrc.includes("t('app.combatPanel.consumablesGroupHint')"))
})
