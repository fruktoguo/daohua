import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, stop as stopEsbuild } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(FRONTEND_ROOT, '..')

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

const tempBundle = path.join(tmpdir(), `daohua-round45-i18n-trigger-${process.pid}-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      import React from 'react'
      import { renderToStaticMarkup } from 'react-dom/server'
      export { React, renderToStaticMarkup }
      export { getT, useI18nStore } from '../i18n/index.ts'
      export { zhCN } from '../i18n/locales/zh-CN.ts'
      export { resolveLocalizedEntityName } from '../game/entityNames.ts'
      export {
        formatCombatTriggersText,
        formatSingleCombatTriggerText,
        parseCombatTriggersText,
        parseSingleCombatTriggerText,
      } from '../game/triggerTextCodec.ts'
      export { isUnconditionalTriggerText } from '../game/triggerTextSyntax.ts'
      export {
        COMMAND_ERROR_I18N_KEYS,
        localizeLoadoutPresetSkippedEntry,
        resolveCommandResultNotice,
      } from '../network/gameClient.ts'
      export { SimulatorProfileEditor } from './simulator/SimulatorProfileEditor.tsx'
      export { createDefaultProfile } from '../game/simulator/engine/attributeResolver.ts'
      export { formatSimulatorWorkerError } from './simulator/CombatSimulatorModal.tsx'
      export { CombatAttributePanel } from './CombatAttributePanel.tsx'
      export { CombatTriggerEditor } from './CombatTriggerEditor.tsx'
      export { useGameStore } from '../game/gameStore.ts'
    `,
  },
      plugins: [
    {
      name: 'sync-chat-image-lease-for-ssr-test',
      setup(b) {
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
        b.onResolve({ filter: /^\.\/Modal$/ }, (args) => {
          if (args.namespace === 'test-stub') return null
          return {
            path: 'modal-ssr-stub',
            namespace: 'test-stub',
          }
        })
        b.onLoad({ filter: /^modal-ssr-stub$/, namespace: 'test-stub' }, () => ({
          loader: 'ts',
          resolveDir: __dirname,
          contents: `
            import React from 'react'
            export {
              isImeComposingKeyEvent,
              isTopEscPopover,
              popEscPopover,
              pushEscPopover,
              useModalStackLayer,
            } from './Modal.tsx'
            export function Modal({ open, children }: { open: boolean; children?: React.ReactNode }) {
              return open ? React.createElement('div', { 'data-ssr-modal': 'true' }, children) : null
            }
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

const mod = await import(pathToFileURL(tempBundle).href)
const {
  React,
  renderToStaticMarkup,
  getT,
  useI18nStore,
  zhCN,
  resolveLocalizedEntityName,
  formatCombatTriggersText,
  formatSingleCombatTriggerText,
  parseCombatTriggersText,
  parseSingleCombatTriggerText,
  isUnconditionalTriggerText,
  COMMAND_ERROR_I18N_KEYS,
  localizeLoadoutPresetSkippedEntry,
  resolveCommandResultNotice,
  formatSimulatorWorkerError,
  CombatAttributePanel,
  CombatTriggerEditor,
  useGameStore,
} = mod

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

async function setTestLocale(locale) {
  await useI18nStore.getState().setLocale(locale)
  Object.assign(useI18nStore.getInitialState(), useI18nStore.getState())
}

test('配表真源对齐：5 门天劫雷技、金丹天劫行动及 15 道途磨炼双语词条零漂移零中文残留', async () => {
  const tribAbilities = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'config', 'game-data', 'abilities', 'tribulation_abilities.json'), 'utf8'),
  )
  for (const row of tribAbilities) {
    assert.equal(zhCN.game.ability[row.id]?.name, row.name)
    assert.equal(zhCN.game.ability[row.id]?.description, row.description)
  }

  const combatActions = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'config', 'game-data', 'actions', 'combat.json'), 'utf8'),
  )
  const tribAction = combatActions.find(a => a.id === 'combat.jindan-tribulation')
  assert.ok(tribAction)
  assert.equal(zhCN.game.action['combat.jindan-tribulation'].name, tribAction.name)
  assert.equal(zhCN.game.action['combat.jindan-tribulation'].description, tribAction.description)

  await useI18nStore.getState().setLocale('en-US')
  try {
    const t = getT()
    for (const key of [
      'combat.trigger.codec.buffNeedBracket',
      'combat.trigger.codec.castingNeedBracket',
      'combat.trigger.inlinePastePlaceholder',
      'combat.trigger.textPlaceholder',
    ]) {
      const val = t(key)
      assert.equal(/[\u4e00-\u9fff]/.test(val), false, `en-US key ${key} leaked CJK: ${val}`)
    }
    const slugs = [
      'qisha', 'taixu', 'wanfa', 'wuji', 'tianzhu',
      'liuguang', 'qianren',
      'xumi', 'buxiu', 'taxu', 'changsheng', 'qinghua', 'tianshang',
      'cangming', 'hongjun',
    ]
    for (const slug of slugs) {
      const trialEn = t(`insight.jindan.trial.${slug}`)
      const shortEn = t(`insight.jindan.trialShort.${slug}`)
      assert.equal(/[\u4e00-\u9fff]/.test(trialEn), false, `en-US trial.${slug} leaked CJK: ${trialEn}`)
      assert.equal(/[\u4e00-\u9fff]/.test(shortEn), false, `en-US trialShort.${slug} leaked CJK: ${shortEn}`)
    }
    assert.match(t('insight.jindan.trialShort.qianren'), /Skills\/talismans -80%/i)
    assert.match(t('insight.jindan.trial.wuji'), /33\.3%/i)
    assert.match(t('insight.jindan.trial.hongjun'), /Lv\.10/i)
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('模拟器境界数值按成员境界开放道途与顺位，不提供正式角色保存入口', () => {
  function render(realmLevel) {
    const member = { ...mod.createDefaultProfile({ fingerprint: 'test' }), realmLevel }
    return renderToStaticMarkup(React.createElement(mod.SimulatorProfileEditor, {
      member, allMembers: [member], index: 0, subTab: 'realm',
    }))
  }
  const half = render(42)
  assert.match(half, /根基点数/)
  assert.match(half, /灵根属性/)
  assert.match(half, /金丹道途/)
  assert.doesNotMatch(half, /属性顺位/)
  const full = render(43)
  assert.match(full, /属性顺位/)
  assert.ok(!full.includes(getT()('insight.statOrder.save')))
})

test('CombatAttributePanel 基础属性只展示最终数值，不显示独立乘区明细', async () => {
  const sampleAttrs = {
    maxHitpoints: 5000,
    maxManapoints: 3000,
    hitpointRegen: 20,
    manapointRegen: 15,
    physicalAttack: 300,
    spellAttack: 420,
    physicalArmor: 200,
    spellResistance: 220,
    accuracy: 50,
    evasion: 40,
    criticalChance: 60,
    criticalAvoidance: 25,
    break: 30,
    parry: 28,
    criticalDamageBonusPoints: 50,
    attackSpeedPoints: 0,
    actionSpeedPoints: 0,
    cooldownReductionPoints: 0,
    cultivationExpBonusPoints: 0,
    combatExpBonusPoints: 0,
    basicAttackBonusPoints: 0,
    skillBonusPoints: 0,
    talismanDamageBonusPoints: 0,
    formationDamageBonusPoints: 0,
    healingBonusPoints: 0,
    threatBonusPoints: 0,
    hpDrainPoints: 0,
    mpDrainPoints: 0,
    damageReflectPoints: 0,
    totalDamageBonusPoints: 0,
    damageAbsorptionPoints: 0,
    physicalDamageBonusPoints: 0,
    physicalDamageReductionPoints: 0,
    spellDamageBonusPoints: 0,
    spellDamageReductionPoints: 0,
    fixedDamageBonusPoints: 0,
    fixedDamageReductionPoints: 0,
    fixedPhysicalDamageBonusPoints: 0,
    fixedPhysicalDamageReductionPoints: 0,
    fixedSpellDamageBonusPoints: 0,
    fixedSpellDamageReductionPoints: 0,
    metalDamageBonusPoints: 0,
    metalDamageReductionPoints: 0,
    woodDamageBonusPoints: 0,
    woodDamageReductionPoints: 0,
    waterDamageBonusPoints: 0,
    waterDamageReductionPoints: 0,
    fireDamageBonusPoints: 0,
    fireDamageReductionPoints: 0,
    earthDamageBonusPoints: 0,
    earthDamageReductionPoints: 0,
    independentMultiplierLayers: [
      { sourceId: 'linggen', displayName: '灵根', ratios: { spellAttack: 0.2, physicalAttack: 0.2, accuracy: 0.45 } },
      { sourceId: 'jindan', displayName: '金丹', ratios: { criticalChance: 0.45 } },
    ],
  }

  await setTestLocale('en-US')
  try {
    const html = renderToStaticMarkup(React.createElement(CombatAttributePanel, { attributes: sampleAttrs }))
    assert.match(html, /Spell ATK.*420/)
    assert.doesNotMatch(html, /Independent Multipliers|Spirit Root|Golden Core|独立乘区|灵根|金丹/)
    const converted = renderToStaticMarkup(React.createElement(CombatAttributePanel, {
      attributes: { ...sampleAttrs, physicalAttack: 0, armor: 329, magicResistance: 0, traits: ['trait.shiyingzhuangjia'] },
      buffs: [{ buffId: 'buff.shuangji-yin', stacks: 1, effects: [], expiresAtUnixSeconds: 60 }],
    }))
    assert.match(converted, /Physical ATK.*>0<.*Spell ATK.*>420<.*Armor.*>329<.*Magic RES.*>0</)
    assert.match(converted, /Polar Conversion: Yin/)
    const wuyue = renderToStaticMarkup(React.createElement(CombatAttributePanel, {
      attributes: { ...sampleAttrs, physicalAttack: 0, spellAttack: 0, traits: ['trait.shenhuawuyue'] },
    }))
    assert.match(wuyue, /Physical ATK.*>0<.*Spell ATK.*>0</)
  } finally {
    await setTestLocale('zh-CN')
  }
})

test('动态九重劫云 tribulation.cloud-1..9 与天劫遭遇 tribulation.jindan.* 双语解析无裸 ID 无中文漏出', async () => {
  await useI18nStore.getState().setLocale('zh-CN')
  let t = getT()
  assert.equal(resolveLocalizedEntityName(t, 'enemy', 'tribulation.cloud-1'), '震雷')
  assert.equal(resolveLocalizedEntityName(t, 'enemy', 'tribulation.cloud-9'), '寂灭')
  assert.equal(resolveLocalizedEntityName(t, 'encounter', 'tribulation.jindan.tianzhu'), '九重天劫·天诛')

  await useI18nStore.getState().setLocale('en-US')
  try {
    t = getT()
    for (let w = 1; w <= 9; w++) {
      const name = resolveLocalizedEntityName(t, 'enemy', `tribulation.cloud-${w}`, '震雷')
      assert.equal(/[\u4e00-\u9fff]/.test(name), false, `cloud-${w} leaked CJK: ${name}`)
      assert.notEqual(name, 'Unknown Enemy')
      assert.notEqual(name, `tribulation.cloud-${w}`)
    }
    const encName = resolveLocalizedEntityName(t, 'encounter', 'tribulation.jindan.tianzhu', '九重天劫·天诛')
    assert.equal(encName, 'Ninefold Tribulation · Tianzhu')
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('配装预设跳过/拒绝 jindan.* 本地化、渡劫/组队命令错误码及模拟器新增异常 en-US 翻译完整', async () => {
  await useI18nStore.getState().setLocale('zh-CN')
  assert.equal(localizeLoadoutPresetSkippedEntry(getT(), 'jindan.tianzhu'), '天诛')
  const zhSkipNotice = resolveCommandResultNotice({
    succeeded: true,
    code: 'OK',
    message: '配装已应用，部分条目跳过：jindan.tianzhu',
    data: { loadoutPresetSkipped: ['jindan.tianzhu'] },
  })
  assert.ok(zhSkipNotice && zhSkipNotice.includes('天诛') && !zhSkipNotice.includes('jindan.tianzhu'))

  await useI18nStore.getState().setLocale('en-US')
  try {
    assert.ok(COMMAND_ERROR_I18N_KEYS.IN_PARTY)
    assert.ok(COMMAND_ERROR_I18N_KEYS.IN_TRIBULATION)
    assert.ok(COMMAND_ERROR_I18N_KEYS.TRIBULATION_DEDICATED_ENTRY_ONLY)

    const enSkipNotice = resolveCommandResultNotice({
      succeeded: true,
      code: 'OK',
      message: '配装已应用',
      data: { loadoutPresetSkipped: ['jindan.tianzhu'] },
    })
    assert.ok(enSkipNotice && enSkipNotice.includes('Tianzhu') && !enSkipNotice.includes('jindan.tianzhu'))

    const enRejectNotice = resolveCommandResultNotice({
      succeeded: false,
      code: 'CONFLICT',
      message: '配装拒绝',
      data: { loadoutPresetRejected: ['jindan.hongjun'] },
    })
    assert.ok(enRejectNotice && enRejectNotice.includes('Hongjun') && !enRejectNotice.includes('jindan.hongjun'))

    for (const code of ['IN_PARTY', 'IN_TRIBULATION', 'TRIBULATION_DEDICATED_ENTRY_ONLY']) {
      const errNotice = resolveCommandResultNotice({
        succeeded: false,
        code,
        message: '中文错误原文',
      })
      assert.ok(errNotice)
      assert.equal(/[\u4e00-\u9fff]/.test(errNotice), false, `error ${code} leaked CJK: ${errNotice}`)
      assert.notEqual(errNotice, 'Invalid operation.')
    }

    const simErrors = [
      '触发条件逻辑连接符必须为 and 或 or。',
      '剩余读条时间条件只可观察自身或目标。',
      '预演档案第 1 名成员金丹道途记录无效。',
      '预演档案第 2 名成员激活金丹道途无效。',
      '预演档案第 1 名成员激活金丹尚未证得品阶。',
      '预演档案第 1 名成员战外增益效果通道无效。',
      '增益效果通道无效。',
    ]
    for (const msg of simErrors) {
      const translated = formatSimulatorWorkerError(new Error(msg), getT())
      assert.equal(/[\u4e00-\u9fff]/.test(translated), false, `simulator error leaked CJK: ${translated}`)
      assert.notEqual(translated, getT()('combat.simulator.error.validationFailed'))
    }
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('释放条件文本 DSL：Unconditional 往返、en-US 规范英文序列化与 zh-CN <-> en-US 跨语言互粘', async () => {
  assert.equal(isUnconditionalTriggerText('Unconditional'), true)
  assert.equal(isUnconditionalTriggerText('unconditional'), true)

  const enCtx = {
    buffs: [
      { id: 'status.shield', name: 'Shield', aliases: ['护盾'] },
    ],
    castingAbilities: [
      { id: 'ability.tiangang-duanyue', name: 'Celestial Mountain Cleave', aliases: ['天罡断岳'] },
    ],
    allowBasicAttackHold: true,
    maxTriggers: 4,
  }
  const zhCtx = {
    buffs: [
      { id: 'status.shield', name: '护盾' },
    ],
    castingAbilities: [
      { id: 'ability.tiangang-duanyue', name: '天罡断岳' },
    ],
    allowBasicAttackHold: true,
    maxTriggers: 4,
  }

  await useI18nStore.getState().setLocale('en-US')
  try {
    assert.deepEqual(parseCombatTriggersText('Unconditional', enCtx), { ok: true, triggers: [] })

    const rules = [
      { dependency: 'ally-lowest-hp', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 30 },
      { dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-inactive-hold-basic', value: 0, abilityId: 'ability.tiangang-duanyue', logic: 'or' },
      { dependency: 'self', condition: 'stun-status', comparator: 'is-active', value: 1 },
      { dependency: 'self', condition: 'buff-stacks', comparator: 'equal', value: 1, buffId: 'status.shield' },
    ]
    const enFormatted = formatCombatTriggersText(rules, enCtx)
    assert.equal(/[\u4e00-\u9fff]/.test(enFormatted), false, `en-US formatted text leaked CJK: ${enFormatted}`)
    assert.match(enFormatted, /\|ability\.tiangang-duanyue\]/)
    assert.match(enFormatted, /\|status\.shield\]/)

    const reparsedEn = parseCombatTriggersText(enFormatted, enCtx)
    assert.equal(reparsedEn.ok, true)
    assert.deepEqual(reparsedEn.triggers, rules)

    // zh-CN 分享文本粘贴进 en-US（无 |id，走 aliases）
    const pastedZhIntoEn = parseCombatTriggersText(
      '自身 状态[护盾] = 0层\n或 目标 施放技能[天罡断岳] 正在施放\n且 目标 剩余读条时间 <= 1.5秒',
      enCtx,
    )
    assert.equal(pastedZhIntoEn.ok, true)
    assert.equal(pastedZhIntoEn.triggers.length, 3)

    // en-US 校验报错不混入中文「自身」
    const badUnitCond = parseSingleCombatTriggerText('Self Alive Count >= 2 units', enCtx)
    assert.equal(badUnitCond.ok, false)
    assert.equal(/[\u4e00-\u9fff]/.test(badUnitCond.error), false, `en-US error leaked CJK: ${badUnitCond.error}`)
    assert.match(badUnitCond.error, /Self/)

    // en-US 导出串粘贴回 zh-CN 客户端无损还原
    await useI18nStore.getState().setLocale('zh-CN')
    const pastedEnIntoZh = parseCombatTriggersText(enFormatted, zhCtx)
    assert.equal(pastedEnIntoZh.ok, true)
    assert.deepEqual(pastedEnIntoZh.triggers, rules)
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('CombatTriggerEditor：关闭态零渲染门控、血量极值目标与控制状态布尔比较器、保存脏稿/IME/Esc 契约', async () => {
  // 1. 关闭态门控壳立即返回空标记
  const closedHtml = renderToStaticMarkup(
    React.createElement(CombatTriggerEditor, {
      open: false,
      title: 'Test Skill',
      onClose: () => {},
      onSave: () => {},
    }),
  )
  assert.equal(closedHtml, '')

  // 2. 展开态在 en-US 下正确渲染血量极值目标与控制状态布尔比较符（不落入 <= 分支）
  useGameStore.setState({
    triggerBuffs: [{ buffId: 'status.shield', name: '护盾' }],
    abilities: [],
  })
  Object.assign(useGameStore.getInitialState(), useGameStore.getState())
  await setTestLocale('en-US')
  try {
    const openHtml = renderToStaticMarkup(
      React.createElement(CombatTriggerEditor, {
        open: true,
        title: 'Test Skill',
        initialTriggers: [
          { dependency: 'ally-lowest-hp', condition: 'stun-status', comparator: 'is-active', value: 1 },
        ],
        onClose: () => {},
        onSave: () => {},
      }),
    )
    assert.match(openHtml, /Lowest-HP Ally/)
    assert.match(openHtml, /Stun/)
    assert.match(openHtml, /is active/)
    assert.equal(openHtml.includes('Threshold'), false, 'Boolean control status must not render numeric threshold input')
  } finally {
    await setTestLocale('zh-CN')
  }

  // 3. 源码结构门禁：验证 textDirty 保存拦截、删除行 inlinePasteIndex 偏移、IME 守卫与 pushEscPopover 接入
  const editorSrc = readFileSync(path.join(FRONTEND_ROOT, 'src', 'components', 'CombatTriggerEditor.tsx'), 'utf8')
  assert.match(editorSrc, /if \(!props\.open\) return null/)
  assert.match(editorSrc, /prev > index \? prev - 1 : prev/)
  assert.match(editorSrc, /if \(textDirty\)\s*\{\s*const parsed = parseCombatTriggersText\(textDraft, codecContext\)/)
  assert.ok((editorSrc.match(/isImeComposingKeyEvent/g) ?? []).length >= 5)
  assert.ok((editorSrc.match(/pushEscPopover\(\)/g) ?? []).length >= 2)
})
