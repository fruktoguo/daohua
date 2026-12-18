import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CombatEncounterState,
  CombatSide,
  CombatantKind,
  CombatantState,
} from '../game/simulator/engine/combatModels.ts'
import {
  CombatBoundaryHookDispatcher,
  advanceCombatTo,
  healingReceivedMultiplier,
  resolveConsumableHitpointRestore,
  resolveHit,
  resolveStrikeDamage,
} from '../game/simulator/engine/combatEngine.ts'
import {
  BuffEffectChannel,
  BuffIds,
  CombatDamageKind,
  CombatElement,
} from '../game/simulator/engine/rules.ts'
import { nextCastingRemainingWakeSeconds } from '../game/simulator/engine/triggerEvaluator.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.resolve(__dirname, '..')

function createTestStats(overrides = {}) {
  return {
    maxHitpoints: 1000,
    maxManapoints: 500,
    attackPower: 100,
    spellAttack: 100,
    attackIntervalSeconds: 2.0,
    defense: 50,
    magicResistance: 50,
    resistanceScale: 100,
    accuracy: 1000,
    evasion: 0,
    critical: 0,
    criticalResistance: 0,
    criticalDamagePoints: 50,
    breakPower: 0,
    parryResolve: 0,
    actionSpeedPoints: 0,
    basicAttackBonusPoints: 0,
    skillBonusPoints: 0,
    physicalDamageBonusPoints: 0,
    spellDamageBonusPoints: 0,
    totalDamageBonusPoints: 0,
    metalDamageBonusPoints: 0,
    woodDamageBonusPoints: 0,
    waterDamageBonusPoints: 0,
    fireDamageBonusPoints: 0,
    earthDamageBonusPoints: 0,
    talismanDamageBonusPoints: 0,
    formationDamageBonusPoints: 0,
    physicalDamageReductionPoints: 0,
    spellDamageReductionPoints: 0,
    metalDamageReductionPoints: 0,
    woodDamageReductionPoints: 0,
    waterDamageReductionPoints: 0,
    fireDamageReductionPoints: 0,
    earthDamageReductionPoints: 0,
    damageAbsorptionPoints: 0,
    threatBonusPoints: 0,
    hpRegen: 50,
    mpRegen: 20,
    fixedDamageBonus: 0,
    fixedPhysicalDamageBonus: 0,
    fixedSpellDamageBonus: 0,
    fixedDamageReduction: 0,
    fixedPhysicalDamageReduction: 0,
    fixedSpellDamageReduction: 0,
    combatExperience: 100,
    damageKind: CombatDamageKind.Physical,
    element: CombatElement.None,
    equipmentPassives: 0,
    traits: [],
    traitLevels: null,
    effects: {
      healingBonusPoints: 0,
      damageReflectPoints: 0,
      hpDrainPoints: 0,
      manaDrainPoints: 0,
    },
    ...overrides,
  }
}

function parseHexToRgb(hex) {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminance([r, g, b]) {
  const toLinear = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA)
  const l2 = relativeLuminance(rgbB)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('GA-FIX-20261214-01 & 07: nextCastingRemainingWakeSeconds skips time-frozen observed units and FreezeUnitClock shifts & expires buffs on same unfreeze tick', () => {
  const player = new CombatantState('player', createTestStats(), [
    {
      ability: { id: 'skill.fireball', castMilliseconds: 3000, discipline: 'spell', damageRatio: 1 },
      level: 1,
      triggers: [],
    },
  ], CombatSide.SideA, CombatantKind.Player)
  const enemy = new CombatantState('enemy:0', createTestStats({ attackIntervalSeconds: 5.0 }), [
    {
      ability: { id: 'skill.boss-cast', castMilliseconds: 4000, discipline: 'spell', damageRatio: 1 },
      level: 1,
      triggers: [],
    },
  ], CombatSide.SideB, CombatantKind.Monster)
  enemy.pendingSkillIndex = 0
  enemy.nextAttackAtSeconds = 4.0
  enemy.setBuff({
    buffId: BuffIds.Guiji,
    expiresAtSeconds: 3.0,
    stacks: 1,
    name: '归寂',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.FreezeUnitClock, value: 1 }],
    statRatios: null,
    sourceUnitId: 'player',
  })

  const wake = nextCastingRemainingWakeSeconds(
    [{ dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 2.0 }],
    player,
    enemy,
    0,
    true,
  )
  assert.equal(wake, Number.POSITIVE_INFINITY)

  // Unfreeze same-tick expiry: non-freeze buff originally expiring at 0.0s gets shifted +3.0s -> 3.0s,
  // and must be cleaned up at the exact 3.0s unfreeze boundary alongside Guiji.
  enemy.setBuff({
    buffId: 'buff.temp-test',
    expiresAtSeconds: 0.0,
    stacks: 1,
    name: '测试状态',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.AttackPower, value: 10 }],
    statRatios: null,
    sourceUnitId: 'enemy:0',
  })
  player.nextAttackAtSeconds = 10.0
  player.sideIndex = 0
  enemy.sideIndex = 0
  const encounter = new CombatEncounterState('enc.test', 42n, [player], 0, [enemy], 0)
  encounter.initializeTraitListeners()
  const dispatcher = new CombatBoundaryHookDispatcher(() => {}, encounter, () => 1.5)
  advanceCombatTo(encounter, 3.0, dispatcher)
  assert.equal(enemy.isTimeFrozen, false)
  assert.equal(enemy.buffStacks(BuffIds.Guiji), 0)
  assert.equal(enemy.buffStacks('buff.temp-test'), 0)
  assert.ok(Math.abs(enemy.nextAttackAtSeconds - 7.0) < 1e-6)
})

test('GA-FIX-20261214-07: BuffEffectChannel 34..40 (Yehuo, HealingReduction, DamageTakenBonus, BasicAttackTakenBonus, MaxHpDecay, MaxMpDrain)', () => {
  const attacker = new CombatantState('player', createTestStats({ attackPower: 100 }), [], CombatSide.SideA, CombatantKind.Player)
  const target = new CombatantState('enemy:0', createTestStats({ defense: 0, magicResistance: 0 }), [], CombatSide.SideB, CombatantKind.Monster)
  attacker.sideIndex = 0
  target.sideIndex = 0
  const encounter = new CombatEncounterState('enc.ch', 7n, [attacker], 0, [target], 0)
  encounter.initializeTraitListeners()

  const baseStrike = resolveStrikeDamage(attacker.effectiveStats, target)
  target.setBuff({
    buffId: BuffIds.Leiyin,
    expiresAtSeconds: 15,
    stacks: 2,
    name: '雷印',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.DamageTakenBonusPoints, value: 20 }],
    statRatios: null,
    sourceUnitId: 'player',
  })
  target.setBuff({
    buffId: BuffIds.Suiyun,
    expiresAtSeconds: 15,
    stacks: 5,
    name: '碎云',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.BasicAttackDamageTakenBonusPoints, value: 2 }],
    statRatios: null,
    sourceUnitId: 'player',
  })
  const boostedStrike = resolveStrikeDamage(attacker.effectiveStats, target)
  assert.ok(Math.abs(boostedStrike / baseStrike - 1.4) < 1e-9)

  const basicCtx = {
    encounter,
    attacker,
    target,
    side: 0n,
    count: 0,
    abilityId: null,
    attackStats: attacker.effectiveStats,
    atSeconds: 0,
    doubleAccuracy: false,
    zeroDirectDamage: false,
    postFinalDamageMultiplier: 1,
    hit: false,
    critical: false,
    broken: false,
    parried: false,
    rawDamage: 0,
    damage: 0,
  }
  resolveHit(basicCtx)
  assert.ok(Math.abs(basicCtx.damage / baseStrike - 1.5) < 1e-9)

  // HealingReceivedReductionPoints: 100 points => 100 / (100 + 100) = 0.5x
  attacker.setBuff({
    buffId: BuffIds.Yehuo,
    expiresAtSeconds: 10,
    stacks: 2,
    name: '业火',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.YehuoBurnPerSecond, value: 0.1 },
      { channel: BuffEffectChannel.HealingReceivedReductionPoints, value: 50 },
    ],
    statRatios: null,
    sourceUnitId: 'enemy:0',
  })
  assert.ok(Math.abs(healingReceivedMultiplier(attacker) - 0.5) < 1e-9)
  assert.ok(Math.abs(resolveConsumableHitpointRestore(200, 0, attacker) - 100) < 1e-9)

  // Environment 1s channels + Yehuo 1s burn
  attacker.setBuff({
    buffId: BuffIds.KurongJieqi,
    expiresAtSeconds: 1_000_000,
    stacks: 1,
    name: '枯荣劫气',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.MaxHpDecayPerSecondRatio, value: 0.02 }],
    statRatios: null,
    sourceUnitId: null,
  })
  attacker.setBuff({
    buffId: BuffIds.ShilingLeiyu,
    expiresAtSeconds: 1_000_000,
    stacks: 1,
    name: '噬灵雷域',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.MaxMpDrainPerSecondRatio, value: 0.1 }],
    statRatios: null,
    sourceUnitId: null,
  })
  attacker.nextAttackAtSeconds = 10
  target.nextAttackAtSeconds = 10
  const res = advanceCombatTo(encounter, 1.0)
  assert.ok(res.events.some((e) => e.abilityId === BuffIds.KurongJieqi && Math.abs(e.damage - 20) < 1e-6))
  assert.ok(res.events.some((e) => e.abilityId === BuffIds.Yehuo && e.damage > 0))
  assert.ok(Math.abs(attacker.manapoints - 450) < 1e-6)
})

test('GA-FIX-20261214-06..12: source contracts, narrow Zustand selectors, wave-permanent sentinel, debuff channels & WCAG AA contrast', async () => {
  const [
    appSrc,
    terminalSrc,
    jindanCalcSrc,
    jindanPanelSrc,
    insightSrc,
    playerCardSrc,
    protocolSrc,
    simEditorSrc,
    buffChannelsSrc,
    arenaSrc,
    effectTooltipSrc,
    itemDisplaySrc,
    catalogSrc,
    validatorSrc,
    presetsSrc,
    jindanCssSrc,
  ] = await Promise.all([
    readFile(path.join(srcRoot, 'App.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'components/TerminalIdleOverlay.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'game/jindanCalculations.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'components/JindanPanel.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'components/InsightPage.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'components/PlayerCardModal.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'network/protocol.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'components/simulator/SimulatorProfileEditor.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'game/buffChannels.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'components/CombatArena.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'components/EffectTooltip.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'components/ItemDisplay.tsx'), 'utf8'),
    readFile(path.join(srcRoot, 'game/simulator/engine/catalog.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'game/simulator/engine/validator.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'game/loadoutPresets.ts'), 'utf8'),
    readFile(path.join(srcRoot, 'styles/jindan.css'), 'utf8'),
  ])

  // GA-FIX-20261214-06: catalog triggerBuffIds & validator buff effects & loadoutPresets trim
  for (const key of ['Shengjizhanfang', 'Yinguo', 'JieyunDecay', 'Suiyun', 'Jilei', 'KurongJieqi', 'ShilingLeiyu']) {
    assert.match(catalogSrc, new RegExp(`BuffIds\\.${key}\\b`))
  }
  assert.match(validatorSrc, /validateProfileBuffEffects/)
  assert.match(presetsSrc, /config\.jindanPathId\.trim\(\)/)

  // GA-FIX-20261214-08: App.tsx & TerminalIdleOverlay.tsx tribulation queue entry name & tier exclusion
  assert.match(appSrc, /resolveTribulationQueuePathId\(entry\)/)
  assert.match(appSrc, /entry\.executionKind === 'tribulation'/)
  assert.match(terminalSrc, /resolveTribulationQueuePathId\(entry\)/)

  // GA-FIX-20261214-09, 11, 12: JindanPanel narrow selectors + activeDuelId + resolveJindanDisplayTitle + Hongjun capacity
  assert.doesNotMatch(jindanPanelSrc, /useGameStore\(state\s*=>\s*state\.queue\.entries\)/)
  assert.match(jindanPanelSrc, /state\.duel\.activeDuelId/)
  assert.match(jindanPanelSrc, /resolveJindanDisplayTitle\(/)
  assert.match(jindanPanelSrc, /tabIndex=\{0\}/)
  assert.match(jindanCalcSrc, /export function resolveJindanDisplayTitle\(/)
  assert.match(insightSrc, /resolveJindanDisplayTitle\(/)
  assert.match(protocolSrc, /jindanPathGrades\?:\s*Record<string,\s*number>\s*\|\s*null/)
  assert.match(playerCardSrc, /resolveJindanDisplayTitle\(/)
  assert.match(simEditorSrc, /resolveJindanExtraTraitCapacity\(member\.jindanActivePathId,\s*member\.jindanPathGrades\)/)

  // GA-FIX-20261214-10: positive-value debuff channels & 900_000s wave-permanent sentinel
  assert.match(buffChannelsSrc, /export const POSITIVE_VALUE_DEBUFF_CHANNELS/)
  assert.match(buffChannelsSrc, /export function isHarmfulBuffEffect\(/)
  assert.match(buffChannelsSrc, /WAVE_PERMANENT_THRESHOLD_SECONDS = 900_000/)
  assert.match(arenaSrc, /isHarmfulBuffEffect\(effect\)/)
  assert.match(effectTooltipSrc, /\(effect\.value < 0 && effect\.channel !== 'threatPoints'\) \|\| isHarmfulBuffEffect\(effect\)/)
  assert.equal((itemDisplaySrc.match(/\(effect\.value < 0 && effect\.channel !== 'threatPoints'\) \|\| isHarmfulBuffEffect\(effect\)/g) ?? []).length, 2)

  // Light-theme WCAG AA >= 4.5:1 on warm gold maxed card background rgb(252, 242, 212)
  assert.match(jindanCssSrc, /\[data-theme='light'\]\s+\.jindan-path-card\.is-proven/)
  const maxedLightBg = [252, 242, 212]
  for (const hex of ['#065f46', '#115e59', '#991b1b', '#6b21a8', '#5b21b6', '#854d0e', '#9a3412', '#075985', '#78350f', '#334155', '#155e75', '#3730a3']) {
    assert.ok(jindanCssSrc.includes(hex), `Expected ${hex} in jindan.css`)
    const ratio = contrastRatio(parseHexToRgb(hex), maxedLightBg)
    assert.ok(ratio >= 4.5, `Expected ${hex} contrast >= 4.5 on maxed light card, got ${ratio.toFixed(2)}`)
  }
})
