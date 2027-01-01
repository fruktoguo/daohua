import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// 使用同一份真实 Store 和设置页，测试环境不加载 Vite 的图标资源。
const { outputFiles: [bundle] } = await build({
  stdin: {
    resolveDir: import.meta.dirname,
    contents: `
      export { useGameStore } from '../game/gameStore'
      export { sendLoadoutReplace } from '../game/loadoutCommands'
      export { gameClient } from './gameClient'
      export { decodePlayerSnapshotDeltaDto, SNAPSHOT_SCHEMA_VERSION } from './snapshot'
      export { SettingsPage } from '../components/SettingsPage'
    `,
  },
  bundle: true, packages: 'external', platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
  loader: { '.css': 'empty', '.webp': 'empty', '.png': 'empty', '.svg': 'empty' },
  banner: { js: 'const emptyGlob = () => ({});' },
  define: { 'import.meta.env': '{}', 'import.meta.glob': 'emptyGlob', 'document.documentElement.dataset': '{}' },
  logOverride: { 'empty-import-meta': 'silent' },
})
const compiled = { exports: {} }
compileFunction(bundle.text, ['require', 'module', 'exports'])(createRequire(import.meta.url), compiled, compiled.exports)
const { useGameStore, sendLoadoutReplace, gameClient, decodePlayerSnapshotDeltaDto, SNAPSHOT_SCHEMA_VERSION, SettingsPage } = compiled.exports

const start = Date.parse('2026-12-21T00:00:00Z') / 1000

function applyBaseline(renameCooldownSeconds = 0) {
  useGameStore.getState().resetGameStore()
  useGameStore.getState().applySnapshot({
    ...useGameStore.getState().toSnapshotView(), version: 1, renameCooldownSeconds,
    serverTimeUnixSeconds: start, serverTimeUnixMilliseconds: start * 1000,
  })
}

async function applyDelta(elapsed, section, data) {
  const current = useGameStore.getState().toSnapshotView()
  const patch = await decodePlayerSnapshotDeltaDto({
    playerId: current.playerId, stateVersion: current.version + 1,
    lastSimulatedAt: new Date((start + elapsed) * 1000).toISOString(),
    changedSections: section ? [{ section, schemaVersion: SNAPSHOT_SCHEMA_VERSION, data }] : [],
  }, current)
  useGameStore.getState().applyPatch(patch)
}

test('功法和消耗品只改「且／或」后，增量合并和下一次换装都保留新条件', async t => {
  applyBaseline()
  const rules = logic => [
    { dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 50 },
    { dependency: 'self', condition: 'current-mana-percentage', comparator: 'greater-than-equal', value: 30, logic },
  ]
  const loadout = (ability, item) => ({
    coreAttributes: { staminaLevel: 1, meridiansLevel: 1, attackLevel: 1, boneLevel: 1, agilityLevel: 1, consciousnessLevel: 1 },
    equipment: [], abilitySlots: [], learnedAbilityIds: ['ability.slash'],
    abilityTriggers: { 'ability.slash': rules(ability) }, consumableTriggers: { 'item.pill-heal': rules(item) },
  })
  await applyDelta(1, 'loadout', loadout('and', 'or'))
  await applyDelta(2, 'loadout', loadout('or', 'and'))
  const { combat } = useGameStore.getState()
  assert.deepEqual(
    [combat.abilityTriggers['ability.slash'][1].logic, combat.consumableTriggers['item.pill-heal'][1].logic],
    ['or', undefined],
  )

  const send = t.mock.method(gameClient, 'sendCommand', () => true)
  sendLoadoutReplace({ equipment: [{ itemId: 'equipment.test', enhancementLevel: 0 }] })
  const [command, payload] = send.mock.calls[0].arguments
  assert.equal(command, 'loadout.replace')
  assert.deepEqual(payload.abilityTriggers, combat.abilityTriggers)
  assert.deepEqual(payload.consumableTriggers, combat.consumableTriggers)
})

test('离开设置后无设置增量，重进时改名冷却按原截止时间继续，到期显示改名入口', async t => {
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  applyBaseline(60)
  // 每次静态渲染都重新挂载设置页；让 Zustand 的服务端渲染快照读取本次的角色状态。
  const initial = useGameStore.getInitialState()
  const saved = { ...initial }
  t.after(() => Object.assign(initial, saved))
  const enterSettings = () => {
    Object.assign(initial, useGameStore.getState())
    return renderToStaticMarkup(createElement(SettingsPage))
  }
  assert.match(enterSettings(), /class="cooldown-tag"/)
  elapsed = 20_000
  await applyDelta(20)
  elapsed = 45_000
  assert.match(enterSettings(), /class="cooldown-tag"[^>]*>[^<]*15秒/)
  elapsed = 60_000
  assert.match(enterSettings(), /class="inline-modify-btn"/)

  await applyDelta(60, 'settings', { presence: 'online', settings: { autoUseSlots: [], renameCooldownUntilUnixSeconds: start + 90 } })
  elapsed = 70_000
  assert.match(enterSettings(), /class="cooldown-tag"[^>]*>[^<]*20秒/)
})
