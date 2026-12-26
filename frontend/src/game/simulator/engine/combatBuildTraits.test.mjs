import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulatorCatalogPayload } from '../../../../../scripts/gen-simulator-catalog.mjs'
import { resolveProfilesResult, restoreToState } from './attributeResolver.ts'
import { buildGameDataCatalog, resolveDungeonClearRewards } from './catalog.ts'
import { completeCombatAdvanceCore, createCombatSearchState, prepareCombatEntry, rechargeCombatSustainedSlots, restoreCombatBattle } from './combatActionRules.ts'
import { advanceCombatTo, applyCombatDamage, resolveConsumableCooldownSeconds, resolveConsumableStrikePower, decideInitialActions, decideNextAction } from './combatEngine.ts'
import { CombatEncounterState, CombatUnitStatsBook, isDebuff } from './combatModels.ts'
import { addSecondsExactTicks, ticksFromUnixSeconds } from './math.ts'
import { buildActionParticipantSnapshot, captureConsumableSlots, createActionParticipationSpec } from './partySessionEngine.ts'
import {
  BATTLE_LIFETIME_SECONDS, BuffEffectChannel, BuffIds, CombatDamageKind, EquipmentPassives, TraitIds,
  createCombatantStats, dungeonTotalRewardMultiplier, parseConsumableEffects,
} from './rules.ts'
import { addQingtianStacks } from './simultaneousWave.ts'
import {
  ActionQueueStatus, CombatExpeditionPhase, SimEventTail, createSimPlayerRuntime,
  applyCombatBuffsToCombatant, combatBuffsFromCombatant,
} from './simulationState.ts'
import { createDefaultProfile, runSimulation } from './simulatorRunner.ts'
import { validateMember } from './validator.ts'
import { buildSkillSlotsFromAbilitySlots } from './triggerEvaluator.ts'
import { advanceIdleSkillResources, pendingActionDurationOf } from './resourceBoundaries.ts'

const catalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
const stats = createCombatantStats(1_000_000, 1001, 0, 100, 10_000, 0, CombatDamageKind.Physical, {
  spellAttack: 2003, maxManapoints: 100_000,
})
const fixture = (overrides = {}, skills = []) => ({ stats: { ...stats, ...overrides }, skills })
const slot = (ability, level = 1) => ({ ability, abilityId: ability.id, level, triggers: [] })
const buff = (buffId, channel, value, sourceUnitId = null) => ({
  buffId, expiresAtSeconds: BATTLE_LIFETIME_SECONDS, stacks: 1, name: buffId,
  resetOnWave: true, missingHitpointsPerStack: 0, effects: [{ channel, value }], statRatios: null, sourceUnitId,
})
const close = (actual, expected) => assert.ok(
  Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${actual} ≠ ${expected}`,
)
const mitigated = (power, resistance = 0, base = 1) => power * (base / (base + resistance))

test('生机绽放保留原有直接治疗、按额定治疗叠层并在整秒消耗爆发（吃术法增伤与火神转火，不暴击不吃技能增幅）', () => {
  const id = TraitIds.Shengjizhanfang
  for (const targetType of ['lowestHitpointsAlly', 'allAllies']) {
    const heal = {
      id: 'ability.test-heal', effectType: 'heal', category: 'spell', element: 'water', targetType,
      healingRatio: 0.5, flatHealing: 25, castMilliseconds: 500, cooldownMilliseconds: 8000, maxTargets: 1,
    }
    const abilities = new Map([[heal.id, heal]])
    const normal = buildSkillSlotsFromAbilitySlots([slot(heal, 6)], abilities)
    const converted = buildSkillSlotsFromAbilitySlots([slot(heal, 6)], abilities, null, [id])
    const customized = buildSkillSlotsFromAbilitySlots([slot(heal, 6)], abilities, { [heal.id]: [] }, [id])
    assert.equal(normal[0].triggers[0].condition, 'lowest-hp-percentage')
    assert.deepEqual(converted[0].triggers, [
      { dependency: 'target-enemy', condition: 'current-hp', comparator: 'greater-than', value: 1 },
    ])
    assert.deepEqual(customized[0].triggers, [])
    const caster = fixture({
      spellAttack: 100, skillBonusPoints: 50,
      critical: 1_000_000, criticalDamagePoints: 200,
      spellDamageBonusPoints: 50,
      effects: { ...stats.effects, healingBonusPoints: 100 },
      traits: [id], traitLevels: { [id]: 11 },
    }, converted)
    const battle = CombatEncounterState.createSymmetric('shengji', 1n,
      [fixture(), fixture()], [caster, fixture(), fixture()])
    const unit = battle.sideB[0]
    unit.hitpoints = 999_900
    battle.sideB[1].hitpoints = battle.sideB[1].stats.maxHitpoints
    battle.sideB[2].hitpoints = 0
    decideInitialActions(battle)

    // t=0.5s：保留正常治疗，按额定总治疗 ×1.5（Lv11）叠加生机绽放层数（含溢出）
    const healStep = advanceCombatTo(battle, 0.5 + 1e-9)
    const healEvents = healStep.events.filter(e => e.abilityId === heal.id)
    const recipients = targetType === 'allAllies' ? 2 : 1
    assert.equal(healEvents.length, recipients)
    close(healEvents.reduce((s, e) => s + e.healing, 0), 100)
    close(unit.hitpoints, 1_000_000)
    const expectedStacks = Math.floor(220 * recipients * 1.5 + 1e-9)
    assert.equal(unit.buffStacks(BuffIds.Shengjizhanfang), expectedStacks)
    assert.equal(battle.sideB[2].hitpoints, 0)

    // t=1.0s：消耗全部层数，对全体存活敌方造成等额术法威力伤害（吃 +50% 术法增伤，不暴击，不二次吃技能增幅）
    const burstStep = advanceCombatTo(battle, 1.0 + 1e-9)
    assert.equal(unit.buffStacks(BuffIds.Shengjizhanfang), 0)
    const bursts = burstStep.events.filter(e => e.abilityId === id)
    assert.deepEqual(bursts.map(e => e.targetId).sort(), ['sideA:0', 'sideA:1'])
    for (const e of bursts) {
      assert.equal(e.damageKind, CombatDamageKind.Spell)
      assert.equal(e.critical, false)
      close(e.damage, mitigated(expectedStacks) * 1.5)
    }
  }
})

test('生机绽放联动血气化盾波末无增幅治疗跨波引爆、火神转火燃魂、阵亡清空与对称同刻互杀判平', () => {
  // 1. 血气化盾波末治疗不再吃治疗增幅，并按额定剩余护盾叠层且跨波保留至下波第 1 秒爆发
  const hero = fixture({
    maxHitpoints: 1000, attackPower: 500, attackIntervalSeconds: 0.5,
    effects: { ...stats.effects, healingBonusPoints: 100 },
    traits: [TraitIds.Xueqihuadun, TraitIds.Shengjizhanfang],
    traitLevels: { [TraitIds.Xueqihuadun]: 1, [TraitIds.Shengjizhanfang]: 3 },
  })
  const weakFoe = fixture({ maxHitpoints: 100, attackPower: 0, attackIntervalSeconds: 10 })
  const w1 = CombatEncounterState.create('xueqi-bloom-w1', 1n, hero, [weakFoe])
  decideInitialActions(w1)
  close(w1.player.hitpoints, 200)
  close(w1.player.shield, 800)
  w1.player.shield = 500
  const w1Res = advanceCombatTo(w1, 2.0)
  assert.equal(w1Res.outcome, 1) // PlayerWon
  close(w1.player.hitpoints, 700) // 1:1 转化，不吃 +100 治疗增幅
  close(w1.player.shield, 0)
  assert.equal(w1.player.buffStacks(BuffIds.Shengjizhanfang), 550)

  const carried = combatBuffsFromCombatant(w1.player, w1.elapsedSeconds)
  assert.ok(carried.some(b => b.buffId === BuffIds.Shengjizhanfang && b.stacks === 550))

  const w2Foe = fixture({ maxHitpoints: 5000, attackPower: 0, attackIntervalSeconds: 10 })
  const w2 = CombatEncounterState.create(
    'xueqi-bloom-w2', 2n,
    fixture({ ...hero.stats, attackPower: 0, attackIntervalSeconds: 10 }),
    [w2Foe, w2Foe],
  )
  applyCombatBuffsToCombatant(carried, w2.player, 0)
  const w2Res = advanceCombatTo(w2, 1.0 + 1e-9)
  assert.equal(w2.player.buffStacks(BuffIds.Shengjizhanfang), 0)
  const w2Bursts = w2Res.events.filter(e => e.abilityId === TraitIds.Shengjizhanfang)
  assert.equal(w2Bursts.length, 2)
  for (const e of w2Bursts) close(e.damage, mitigated(550))

  // 1.5 甘露持续治疗、自然回复与气血汲取不叠加生机绽放层数
  const nonDirectHero = fixture({
    maxHitpoints: 1000, hpRegen: 200, attackPower: 100, attackIntervalSeconds: 0.4,
    effects: { ...stats.effects, hpDrainPoints: 50 },
    traits: [TraitIds.Shengjizhanfang],
  })
  const nonDirectBattle = CombatEncounterState.create('bloom-non-direct', 4n, nonDirectHero, [w2Foe])
  nonDirectBattle.player.hitpoints = 500
  nonDirectBattle.player.setBuff({
    buffId: 'buff.ganlu', expiresAtSeconds: 10, stacks: 50, name: '甘露',
    resetOnWave: false, missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.HpRegenPerSecond, value: 1 }],
    statRatios: null, sourceUnitId: null,
  })
  decideInitialActions(nonDirectBattle)
  advanceCombatTo(nonDirectBattle, 5.1)
  assert.equal(nonDirectBattle.player.buffStacks(BuffIds.Shengjizhanfang), 0)

  // 1.6 战斗中瞬间回血丹药按额定瞬回量（含溢出）叠层并在整秒引爆（配合藏锋禁用普攻，确保全部伤害均来自丹药叠层）
  const pillItem = [...catalog.items.values()].find(i => i.category === 'consumable' && (i.consumable?.hitpointRestoreRegenRatio ?? 0) > 0)
  assert.ok(pillItem)
  const pillMember = {
    ...createDefaultProfile(catalog),
    realmLevel: 40,
    traitIds: [TraitIds.Shengjizhanfang, TraitIds.Cangfeng],
    unlockedTraits: [
      { id: TraitIds.Shengjizhanfang, level: 1, exp: 0 },
      { id: TraitIds.Cangfeng, level: 1, exp: 0 },
    ],
    combatAutoUseSlots: [
      { actionType: 'combat', slotIndex: 0, itemId: pillItem.id, quantity: 5, enabled: true, remainingDurationSeconds: 0, cooldownUntilUnixSeconds: 0, group: 'general' },
    ],
    consumableTriggers: {
      [pillItem.id]: [{ dependency: 'target-enemy', condition: 'current-hp', comparator: 'greater-than', value: 0 }],
    },
    assets: [{ itemId: pillItem.id, variant: '', quantity: 5 }],
  }
  const pillSim = runSimulation({
    formatVersion: 1,
    nodeId: 'node.yunxi-village',
    actionId: 'combat.hunt-qi-beast',
    difficulty: 0,
    durationSeconds: 30,
    seed: '20261213',
    environment: {
      formatVersion: 1,
      gameDataFingerprint: catalog.fingerprint,
      capturedAtUnixSeconds: 1_700_000_000,
      nodes: [{ nodeId: 'node.yunxi-village', buildings: [], effects: { monsterWeakenRatio: 0 }, usages: [] }],
    },
    members: [pillMember],
  }, catalog)
  assert.ok(
    pillSim.members[0].combatStats.some(u =>
      u.damageSources?.some(s =>
        s.sourceKey === TraitIds.Shengjizhanfang && s.spell > 0 && s.physical === 0 && s.trueDamage === 0)),
    '战斗中服用瞬间回血丹药应触发「生机绽放」并产出归属 trait.shengjizhanfang 的术法伤害统计',
  )

  // 2. 火神转火吃火增伤并触发燃魂
  const fireHero = fixture({
    fireDamageBonusPoints: 30, attackPower: 0, attackIntervalSeconds: 10,
    traits: [TraitIds.Shengjizhanfang, TraitIds.Huoshen, TraitIds.Ranhun],
  })
  const fireBattle = CombatEncounterState.create('bloom-fire', 3n, fireHero, [w2Foe])
  fireBattle.player.setBuff({
    buffId: BuffIds.Shengjizhanfang, expiresAtSeconds: BATTLE_LIFETIME_SECONDS, stacks: 1000,
    name: '生机绽放', resetOnWave: false, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null,
  })
  const fireRes = advanceCombatTo(fireBattle, 1.0 + 1e-9)
  const fireBurst = fireRes.events.find(e => e.abilityId === TraitIds.Shengjizhanfang)
  assert.ok(fireBurst)
  const expectedFireDmg = mitigated(1000) * 1.3
  close(fireBurst.damage, expectedFireDmg)
  assert.equal(fireBattle.enemies[0].buffStacks(BuffIds.Ranhun), Math.floor(expectedFireDmg * 0.02))

  // 3. 阵亡立即清空生机绽放层数
  applyCombatDamage(fireBattle, fireBattle.enemies[0], fireBattle.player, 10_000_000)
  assert.equal(fireBattle.player.isAlive, false)
  assert.equal(fireBattle.player.buffStacks(BuffIds.Shengjizhanfang), 0)

  // 4. 对称同刻爆发互杀判平
  const glass = fixture({
    maxHitpoints: 500, attackPower: 0, attackIntervalSeconds: 10,
    traits: [TraitIds.Shengjizhanfang],
  })
  const sym = CombatEncounterState.createSymmetric('bloom-sym', 1n, [glass], [glass])
  for (const u of [sym.sideA[0], sym.sideB[0]]) {
    u.setBuff({
      buffId: BuffIds.Shengjizhanfang, expiresAtSeconds: BATTLE_LIFETIME_SECONDS, stacks: 2000,
      name: '生机绽放', resetOnWave: false, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null,
    })
  }
  const symRes = advanceCombatTo(sym, 1.0 + 1e-9)
  assert.equal(symRes.outcome, 3) // Draw
  assert.equal(sym.sideA[0].isAlive, false)
  assert.equal(sym.sideB[0].isAlive, false)
})

test('引导快慢用原始 CD 资格、覆盖续跳；导管之王用完整原始时长且先于固定伤害', () => {
  const channel = {
    id: 'ability.test-channel', category: 'spell', targetType: 'targetEnemy',
    damageRatio: 1, castMilliseconds: 500, cooldownMilliseconds: 48_000,
    channel: { ticks: 10, buffId: 'buff.test-channel' },
  }
  for (const [trait, actionMultiplier, cooldownMultiplier, fillMultiplier] of [
    [TraitIds.Wobudaole, 100 / 850, 1 / 2, 1],
    [TraitIds.Bietingzhiyindao, 4, 1 / 6, 4],
  ]) {
    const king = TraitIds.Daoguanzhiwang
    const player = fixture({
      traits: [trait, king], traitLevels: { [trait]: 11, [king]: 11 },
      cooldownReductionPoints: 200, attackIntervalSeconds: 3, spellAttack: 100, fixedDamageBonus: 7,
    }, [slot(channel)])
    const battle = CombatEncounterState.create('guide', 1n, player, [fixture()])
    decideInitialActions(battle)
    const tickSeconds = 0.5 * actionMultiplier
    close(battle.player.nextAttackAtSeconds, tickSeconds)
    close(battle.player.skillCooldownUntil[0], tickSeconds * 10 + 48 * cooldownMultiplier)
    const ticks = advanceCombatTo(battle, tickSeconds * 10 + 1e-9).events.filter(e => e.abilityId === channel.id)
    assert.equal(ticks.length, 10)
    for (const [i, event] of ticks.entries()) {
      close(event.atSeconds, tickSeconds * (i + 1))
      close(event.damage, mitigated(100) * 1.75 + 7)
    }
    close(battle.player.nextAttackAtSeconds - ticks[9].atSeconds, 3 * fillMultiplier)
    const filler = { ...channel, id: 'ability.test-fill', channel: null, cooldownMilliseconds: 0 }
    const fill = CombatEncounterState.create('guide-fill', 1n, { ...player, skills: [slot(filler)] }, [fixture()])
    decideInitialActions(fill)
    close(fill.player.nextAttackAtSeconds, 0.5 * fillMultiplier)
  }
})

test('预演的行动条按每一跳排定的时长计，速度状态到期只改变下一跳', () => {
  const channel = {
    id: 'ability.test-tempo-display', category: 'spell', targetType: 'targetEnemy', damageRatio: 1,
    castMilliseconds: 500, cooldownMilliseconds: 48_000, channel: { ticks: 3, buffId: 'buff.test-tempo-channel' },
  }
  const player = fixture({ traits: [TraitIds.Bietingzhiyindao] }, [slot(channel)])
  const battle = CombatEncounterState.createSymmetric('guide-display', 1n, [player], [fixture()])
  const unit = battle.sideA[0]
  const haste = 'buff.test-tempo-haste'
  unit.setBuff({ ...buff(haste, BuffEffectChannel.ActionSpeedPoints, 200), expiresAtSeconds: 0.2 })
  decideInitialActions(battle)
  close(pendingActionDurationOf(unit), 0.5)
  advanceCombatTo(battle, 0.25)
  assert.equal(unit.buffStacks(haste), 0)
  close(unit.nextAttackAtSeconds, 0.5)
  close(pendingActionDurationOf(unit), 0.5)
  advanceCombatTo(battle, 0.5)
  close(unit.nextAttackAtSeconds, 2)
  close(pendingActionDurationOf(unit), 1.5)
})

test('奇物节用按槽位而非数组下标判定，未启用的组队阵盘不进入时钟', () => {
  const itemId = 'item.juling-formation-disk'
  const slot = { itemId, enabled: true, actionType: 'combat', group: 'general', slotIndex: 2, remainingDurationSeconds: 0 }
  const disabled = { ...slot, slotIndex: 0, enabled: false, remainingDurationSeconds: 60 }
  assert.deepEqual(captureConsumableSlots([disabled, slot], catalog).map(s => s.slotIndex), [2])
  const sample = (seed, autoUseSlots) => {
    const battle = CombatEncounterState.create('qiwu', seed, fixture({ consumableSavePoints: 25 }), [fixture()])
    const player = { state: { autoUseSlots }, markDirty() {}, recordStats() {} }
    const deltas = new Map()
    assert.ok(rechargeCombatSustainedSlots(player, catalog, { get: () => 1 }, 0, battle, deltas, new SimEventTail()))
    return deltas.size
  }
  const results = new Set()
  for (let seed = 1n; seed <= 32n; seed++) {
    const spent = sample(seed, [slot])
    assert.equal(sample(seed, [disabled, slot]), spent)
    results.add(spent)
  }
  assert.deepEqual(results, new Set([0, 1]))
})

test('奇物模拟：载具与普通奇物分别强化并同时生效，拒绝同位重复和越级穿戴', () => {
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: { monsterWeakenRatio: 0 }, usages: [] }
  const mount = { itemId: 'equipment.qiwu-chengfengzhuye', enhancementLevel: 7 }
  const qiwu = { itemId: 'equipment.qiwu-wenyuyaochu', enhancementLevel: 11 }
  const profile = { ...createDefaultProfile(catalog), realmLevel: 19, equipment: [mount, qiwu] }
  validateMember(profile, 0, catalog)
  const snapshot = buildActionParticipantSnapshot(restoreToState(profile, 0, nodeId, node, catalog, 0), catalog)
  close(snapshot.searchSpeedPoints, 6 * 1.05 ** 7)
  close(snapshot.stats.consumableEffectPoints, 6 * 1.05 ** 11)
  for (const id of ['chiyufeisuo', 'dishuitonglou']) {
    const extra = { itemId: `equipment.qiwu-${id}`, enhancementLevel: 0 }
    assert.throws(() => validateMember({ ...profile, equipment: [mount, qiwu, extra] }, 0, catalog), /装备槽位冲突/)
  }
  assert.throws(() => validateMember({ ...profile, realmLevel: 18 }, 0, catalog), /未达到装备所需境界/)
})

test('奇物模拟：配表和强化写入参战快照，增效不叠乘，剩余阵盘增效按本场定格', () => {
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: { monsterWeakenRatio: 0 }, usages: [] }
  const snapshot = (name, enhancementLevel = 0) => {
    const profile = { ...createDefaultProfile(catalog), realmLevel: 54,
      combatAutoUseSlots: [{ actionType: 'combat', group: 'general', slotIndex: 0, enabled: true, quantity: 1,
        itemId: 'item.tianlei-formation-disk', remainingDurationSeconds: 90, consumableEffectPoints: 6, cooldownUntilUnixSeconds: 0 }],
      equipment: [{ itemId: `equipment.qiwu-${name}`, enhancementLevel }] }
    return buildActionParticipantSnapshot(restoreToState(profile, 0, nodeId, node, catalog, 0), catalog)
  }
  const clock = snapshot('zhouyeshuanggui', 20).stats
  assert.equal(resolveConsumableCooldownSeconds({ displaySubCategory: 'pill' }, { cooldownSeconds: 60 },
    [], null, clock.consumableCooldownReductionPoints).toFixed(2), '40.61')
  const active = snapshot('yusuidanding')
  const potency = active.stats
  assert.equal(active.sustainedBuffs[0].remainingSeconds, 90)
  assert.deepEqual(active.sustainedBuffs[0].effects, [{ channel: BuffEffectChannel.FormationEffectPoints, value: 10 }])
  assert.equal(snapshot('zhouyeshuanggui').sustainedBuffs[0].effects, null)
  const damage = resolveConsumableStrikePower({ displaySubCategory: 'talisman' }, {
    flatDamage: 1000, manaDamageRatio: 0, hitpointDamageRatio: 0, spellAttackRatio: 0, physicalAttackRatio: 0,
  }, { ...potency, talismanDamageBonusPoints: 0 })
  close(damage, 1100)
  assert.deepEqual(parseConsumableEffects({ buffId: 'formation.tianlei' }, potency.consumableEffectPoints, true),
    [{ channel: BuffEffectChannel.FormationEffectPoints, value: 10 }])
  close(snapshot('zhaohaikunyi', 20).searchSpeedPoints, 12 * 1.05 ** 20)
})

test('身化五岳预览与参战快照只减半一次，实时护甲不重复转入派生攻击', () => {
  const id = TraitIds.Shenhuawuyue
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: { monsterWeakenRatio: 0 }, usages: [] }
  const plain = { ...createDefaultProfile(catalog), realmLevel: 60, hitpoints: 1e6, maxHitpoints: 1e6, manapoints: 1 }
  const equipped = { ...plain, traitIds: [id], unlockedTraits: [{ id, level: 3, exp: 0 }] }
  const [base, preview] = resolveProfilesResult({ formatVersion: 1, nodeId, members: [plain, equipped],
    environment: { formatVersion: 1, gameDataFingerprint: catalog.fingerprint, capturedAtUnixSeconds: 0, nodes: [node] } }, catalog).members
  const state = restoreToState(equipped, 0, nodeId, node, catalog, 0)
  const { stats: raw } = buildActionParticipantSnapshot(state, catalog)
  close(raw.maxHitpoints, base.attributes.maxHitpoints / 2)
  close(raw.maxManapoints, base.attributes.maxManapoints / 2)
  close(state.hitpoints, raw.maxHitpoints)
  close(state.manapoints, 1)
  const limits = raw.maxHitpoints * 0.2 + raw.maxManapoints * 0.1
  const armor = raw.defense + (base.attributes.physicalAttack + base.attributes.spellAttack + limits) * 1.1
  close(preview.attributes.armor, armor)
  assert.deepEqual([preview.attributes.physicalAttack, preview.attributes.spellAttack], [0, 0])
  const unit = CombatEncounterState.create('wuyue', 1n, fixture(raw), [fixture()]).player
  close(unit.effectiveStats.defense, armor)
  unit.restoreTraits([id, TraitIds.Shiyingzhuangjia], { [id]: 3 })
  unit.setBuff(buff('buff.test-ad', BuffEffectChannel.AttackPower, 12))
  unit.setBuff(buff('buff.test-ap', BuffEffectChannel.SpellAttackPostRatio, 0.5))
  unit.setBuff(buff('buff.test-armor', BuffEffectChannel.DefensePostRatio, 1))
  unit.setBuff(buff('buff.test-extra', BuffEffectChannel.ConvertedAttackPower, 500))
  unit.setBuff({ ...buff(BuffIds.ShuangjiYang), effects: null })
  const expected = (raw.defense + raw.magicResistance + (raw.attackPower + 12 + raw.spellAttack * 1.5 + limits) * 1.1) * 2
  close(unit.effectiveStats.defense, expected)
  const restored = CombatEncounterState.create('wuyue', 1n, fixture(raw), [fixture()]).player
  CombatEncounterState.applySnapshot(restored, CombatEncounterState.snapshot(unit), raw.maxHitpoints, raw.maxManapoints)
  close(restored.effectiveStats.defense, expected)
  assert.deepEqual([restored.effectiveStats.attackPower, restored.effectiveStats.spellAttack], [0, 0])
})

test('身化五岳技能保留固定伤害，不再追加基础物攻或战斗加攻', () => {
  const strike = { id: 'ability.test-wuyue', category: 'physical', targetType: 'targetEnemy',
    damageRatio: 1, flatDamage: 100, castMilliseconds: 1000, cooldownMilliseconds: 60000 }
  const player = fixture({ traits: [TraitIds.Shenhuawuyue] }, [slot(strike)])
  const battle = CombatEncounterState.create('wuyue', 1n, player, [fixture()])
  battle.player.setBuff(buff('buff.test-ad', BuffEffectChannel.AttackPower, 12))
  decideInitialActions(battle)
  const hit = advanceCombatTo(battle, 1).events.find(e => e.abilityId === strike.id)
  close(hit.damage, mitigated(100))
})

test('适应装甲仅转换受击侧：双抗增益各一次，群攻和持续伤害逐目标分账，五行不变', () => {
  const spell = { id: 'ability.test-spell', category: 'spell', targetType: 'allEnemies', damageRatio: 1,
    castMilliseconds: 1000, cooldownMilliseconds: 60000 }
  const caster = fixture({ spellAttack: 1000, resistanceBase: 120, spellDamageBonusPoints: 50, physicalDamageBonusPoints: 500,
    fixedSpellDamageBonus: 7, fixedPhysicalDamageBonus: 777, traits: [TraitIds.Huoshen] }, [slot(spell)])
  const defenses = { defense: 100, magicResistance: 20, physicalDamageReductionPoints: 25,
    spellDamageReductionPoints: 75, fixedPhysicalDamageReduction: 10, fixedSpellDamageReduction: 5 }
  const battle = CombatEncounterState.create('armor', 1n, caster, [
    fixture({ ...defenses, traits: [TraitIds.Shiyingzhuangjia] }), fixture(defenses),
  ])
  battle.statsBook = new CombatUnitStatsBook()
  const [armored, plain] = battle.enemies
  assert.equal(armored.effectiveStats.defense, 120)
  armored.restoreTraits([TraitIds.Shiyingzhuangjia], { [TraitIds.Shiyingzhuangjia]: 3 })
  close(armored.effectiveStats.defense, 122)
  close(armored.effectiveStats.physicalDamageReductionPoints, 107.5)
  close(armored.effectiveStats.fixedPhysicalDamageReduction, 15.5)
  armored.restoreTraits([TraitIds.Shiyingzhuangjia], null)
  assert.equal(armored.incomingDamageKind(CombatDamageKind.True), CombatDamageKind.True)
  armored.setBuff(buff('buff.test-resistance', BuffEffectChannel.ResistancePoints, 50))
  armored.setBuff(buff('buff.test-resist', BuffEffectChannel.MagicResistancePostRatio, 1))
  armored.setBuff(buff('buff.test-armor', BuffEffectChannel.DefensePostRatio, -1))
  const a = armored.effectiveStats
  assert.deepEqual([a.defense, a.magicResistance, a.physicalDamageReductionPoints, a.spellDamageReductionPoints,
    a.fixedPhysicalDamageReduction, a.fixedSpellDamageReduction], [120, 0, 100, 0, 15, 0])
  for (const enemy of battle.enemies) {
    enemy.setBuff(buff('buff.test-burn', BuffEffectChannel.FireSpellDamagePerSecond, 1000, battle.player.id))
  }
  decideInitialActions(battle)
  const hits = advanceCombatTo(battle, 1).events.filter(e => e.abilityId === spell.id || e.abilityId === TraitIds.Ranhun)
  const physical = mitigated(1000, 120, 120) * 1.5 / 2 + 7 - 15
  const magical = mitigated(1000, 20, 120) * 1.5 / 1.75 + 7 - 5
  for (const [unit, kind, damage] of [[armored, CombatDamageKind.Physical, physical], [plain, CombatDamageKind.Spell, magical]]) {
    const received = hits.filter(e => e.targetId === unit.id)
    assert.equal(received.length, 2)
    for (const hit of received) {
      assert.equal(hit.damageKind, kind)
      close(hit.damage, damage)
    }
  }
  const report = battle.statsBook.entries.find(e => e.unitKey === 'player')
  close(report.damageDealtPhysical, physical * 2)
  close(report.damageDealtSpell, magical * 2)
  close(report.damageDealtByElement.fire, (physical + magical) * 2)
})

test('双极按功法等级授层，攻基实时重算，额外物攻不回流', () => {
  const yin = catalog.abilities.get('ability.shuangji-yin')
  const yang = catalog.abilities.get('ability.shuangji-yang')
  const strike = (id, category) => ({
    id, category, targetType: 'targetEnemy', damageRatio: 1, castMilliseconds: 1000, cooldownMilliseconds: 60_000,
  })
  const physical = strike('ability.test-physical', 'physical')
  const spell = strike('ability.test-spell', 'spell')
  for (const [ability, other, lock, stacks] of [
    [yin, yang, BuffIds.ShuangjiYin, 150],
    [yang, yin, BuffIds.ShuangjiYang, 50],
  ]) {
    const boosted = fixture({ skillBonusPoints: 50, effects: { ...stats.effects, healingBonusPoints: 100 } }, [slot(ability, 2)])
    const upgraded = CombatEncounterState.create('shuangji-level', 1n, boosted, [fixture()])
    decideInitialActions(upgraded)
    advanceCombatTo(upgraded, 1)
    assert.equal(upgraded.player.buffStacks(lock), ability === yin ? 153 : 51)
    assert.equal(upgraded.player.effectiveStats.attackPower, ability === yin ? 0 : 1511)
    assert.equal(upgraded.player.effectiveStats.spellAttack, ability === yang ? 0 : 2768)

    const player = fixture({}, [slot(ability), slot(other), slot(physical), slot(spell)])
    const battle = CombatEncounterState.create('shuangji', 1n, player, [fixture()])
    decideInitialActions(battle)
    const unit = battle.player
    unit.setBuff(buff('buff.test-physical', BuffEffectChannel.AttackPower, 100))
    unit.setBuff(buff('buff.test-extra', BuffEffectChannel.ConvertedAttackPower, 200))
    advanceCombatTo(battle, 1)
    assert.equal(unit.effectiveStats.attackPower, ability === yin ? 0 : 1801)
    assert.equal(unit.effectiveStats.spellAttack, ability === yang ? 0 : 2828)
    unit.setBuff(buff('buff.test-physical-post', BuffEffectChannel.AttackPowerPostRatio, 1))
    unit.setBuff(buff('buff.test-spell-post', BuffEffectChannel.SpellAttackPostRatio, -1))
    const result = advanceCombatTo(battle, 3)
    assert.equal(unit.buffStacks(lock), stacks)
    assert.equal(isDebuff(unit.buffs.find(b => b.buffId === lock)), false)
    assert.ok(!result.events.some(e => e.abilityId === other.id))
    const gainPhysical = ability === yang ? (1101 + 200 + 250) * 2 : 0
    const effectiveSpell = ability === yin ? (2003 + 1651) / 2 : 0
    close(result.events.find(e => e.abilityId === physical.id).damage, mitigated(gainPhysical))
    close(result.events.find(e => e.abilityId === spell.id).damage, mitigated(effectiveSpell))
    const carry = combatBuffsFromCombatant(unit, battle.elapsedSeconds)
    assert.deepEqual(carry.map(e => [e.buffId, e.remainingSeconds, e.stacks, e.effects]), [[lock, 58, stacks, null]])
    const next = CombatEncounterState.create('shuangji-next', 1n, player, [fixture()])
    applyCombatBuffsToCombatant(carry, next.player, next.elapsedSeconds)
    assert.equal(next.player.effectiveStats.attackPower, ability === yin ? 0 : 1501)
    assert.equal(next.player.effectiveStats.spellAttack, ability === yang ? 0 : 2753)
    decideInitialActions(next)
    assert.equal(next.player.pendingSkillIndex, 2)
    advanceCombatTo(next, 58)
    assert.equal(next.player.buffStacks(lock), 0)
    assert.equal(next.player.effectiveStats.attackPower, 1001)
    assert.equal(next.player.effectiveStats.spellAttack, 2003)
  }
  const empty = CombatEncounterState.create('shuangji-zero', 1n, fixture({ attackPower: 0 }, [slot(yin), slot(yang)]), [fixture()])
  decideInitialActions(empty)
  advanceCombatTo(empty, 1)
  assert.equal(empty.player.buffStacks(BuffIds.ShuangjiYin), 150)
  assert.equal(empty.player.pendingSkillIndex, -1)
})

test('双极锁剩余秒数只由原行动携带，寻敌不走战斗时钟', () => {
  const unix = 1_700_000_000
  const at = ticksFromUnixSeconds(unix)
  const nodeId = 'node.yunxi-village'
  const encounter = catalog.encounters.get(catalog.worldNodes.get(nodeId).encounterIds[0])
  const player = createSimPlayerRuntime(restoreToState(createDefaultProfile(catalog),
    0, nodeId, { nodeId, effects: {}, buildings: [], usages: [] }, catalog, unix))
  const action = { id: 'a', actionId: 'combat.hunt-qi-beast', difficulty: 0, remainingRepeats: -1,
    completedRepeats: 0, status: ActionQueueStatus.Running, progressSeconds: 0, participation: null }
  const enter = plan => {
    const search = plan.expedition ?? createCombatSearchState(player, encounter, CombatExpeditionPhase.InitialSearch, catalog, 0, 1n)
    return prepareCombatEntry(player, plan, encounter, search, catalog, null, at, new SimEventTail()).battle
  }
  player.actions.push(action)
  const battle = enter(action)
  const lock = BuffIds.ShuangjiYang
  battle.player.setBuff({ ...buff(lock), effects: null,
    expiresAtSeconds: 1, resetOnWave: false })
  for (const enemy of battle.enemies) enemy.hitpoints = 0
  const won = { fromSeconds: 0, outcome: 1, events: [], playerDeathTimestamps: [] }
  completeCombatAdvanceCore(player, action, encounter, catalog, battle, won, at, addSecondsExactTicks(at, 1),
    { remainingSeconds: 1, completedActions: 0, completedRepeats: 0 }, new Map(), new SimEventTail())
  assert.deepEqual(player.state.combatBuffCarry, [])
  advanceIdleSkillResources(player, 5)
  assert.deepEqual(action.expedition.soloConversionCarry.map(b => b.remainingSeconds), [1])
  const other = enter({ ...action, id: 'b', expedition: null })
  assert.equal(other.player.buffStacks(lock), 0)
  const same = enter(action)
  assert.equal(same.player.buffStacks(lock), 1)
  advanceCombatTo(same, 1)
  assert.equal(same.player.buffStacks(lock), 0)
})

test('擎天只认敌方实损，旧怒与原双抗决定同刻附伤，主附段只给一次受击层', () => {
  const trait = TraitIds.Qingtianzhinu
  const p = fixture({ traits: [trait], defense: 50, magicResistance: 50 })
  const dot = CombatEncounterState.createAllied('qingtian-dot', 2n, [p, fixture()], 0, [fixture()])
  dot.player.shield = 1000
  applyCombatDamage(dot, dot.playerAllies[1], dot.player, 10)
  applyCombatDamage(dot, dot.enemies[0], dot.player, 0)
  assert.equal(dot.player.buffStacks(BuffIds.Qingtian), 0)
  for (let i = 0; i < 49; i++) applyCombatDamage(dot, dot.enemies[0], dot.player, 1)
  dot.player.setBuff(buff('buff.test-burn', BuffEffectChannel.FireSpellDamagePerSecond, 100, dot.enemies[0].id))
  advanceCombatTo(dot, 1)
  assert.equal(dot.player.buffStacks(BuffIds.Qingtian), 50)
  assert.equal(dot.player.buffStacks(BuffIds.QingtianRage), 1)
  applyCombatDamage(dot, dot.enemies[0], dot.player, 10_000_000)
  assert.equal(dot.player.buffStacks(BuffIds.Qingtian), 0)
  assert.equal(dot.player.buffStacks(BuffIds.QingtianRage), 0)

  for (const seed of [2n, 3n]) {
    const same = CombatEncounterState.createSymmetric('qingtian-beat', seed,
      [fixture({ ...p.stats, resistanceBase: 149, attackIntervalSeconds: 1, basicAttackBonusPoints: 100 })],
      [fixture({
        traits: [trait, TraitIds.Xuyi], attackIntervalSeconds: 1, defense: 100,
        equipmentPassives: EquipmentPassives.Jianjue,
        physicalDamageReductionPoints: 100, damageAbsorptionPoints: 100,
        fixedPhysicalDamageReduction: 0.1, fixedDamageReduction: 0.1,
      })])
    const [attacker, target] = [same.sideA[0], same.sideB[0]]
    addQingtianStacks(attacker, 50)
    addQingtianStacks(target, 49)
    target.shield = 10_000
    const hits = advanceCombatTo(same, 1).events.filter(e => e.abilityId === trait)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].attackerId, attacker.id)
    close(hits[0].damage, mitigated(15, 149, 149) / 4 - 0.2)
    assert.equal(attacker.buffStacks(BuffIds.QingtianRage), 2)
    assert.equal(target.buffStacks(BuffIds.QingtianRage), 1, '波初未开启的怒不能被同拍普攻递增')
    assert.equal(target.buffStacks(BuffIds.Jianjue), 1)
    assert.equal(target.buffStacks(BuffIds.Xuyi), 0, '只损护盾不攒蓄意')
  }
  const miss = CombatEncounterState.create('qingtian-miss', 1n,
    fixture({ ...p.stats, attackIntervalSeconds: 1 }), [fixture({ evasion: 1e20 })])
  addQingtianStacks(miss.player, 50)
  const misses = advanceCombatTo(miss, 9).events
  assert.ok(misses.every(e => !e.hit && e.abilityId === null))
  assert.equal(misses.length, 9)
  assert.equal(miss.player.buffStacks(BuffIds.QingtianRage), 10)
})

test('真正的战斗按无参战会话的冻结档恢复妖兽四倍气血；副本只增加逐怪修为', () => {
  const trait = TraitIds.Zhenzhengdezhandou
  const plain = createDefaultProfile(catalog)
  const equipped = { ...plain, traitIds: [trait], unlockedTraits: [{ id: trait, level: 11, exp: 0 }] }
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: { monsterWeakenRatio: 0.5 }, usages: [] }
  const encounter = catalog.encounters.get(catalog.worldNodes.get(nodeId).encounterIds[0])
  const def = [...catalog.actions.values()].find(a => a.executionKind !== 'dungeon' &&
    (!a.allowedNodeIds || a.allowedNodeIds.has(nodeId)) && !a.excludedNodeIds?.has(nodeId))
  const unix = 1_700_000_000
  const ticks = ticksFromUnixSeconds(unix)
  const entry = (profile, party = false) => {
    const player = createSimPlayerRuntime(restoreToState(profile, 0, nodeId, node, catalog, unix))
    const spec = party
      ? createActionParticipationSpec('true-fight-party', encounter.id, nodeId, 12n, unix,
        [buildActionParticipantSnapshot(player.state, catalog)], def.id, 0.5, 2)
      : null
    const search = createCombatSearchState(player, encounter, CombatExpeditionPhase.InitialSearch, catalog, 0, 12n, 1, spec)
    const action = { id: 'test', actionId: def.id, difficulty: 2, remainingRepeats: -1, completedRepeats: 0,
      status: ActionQueueStatus.Running, progressSeconds: 0, participation: spec ? { spec } : null, expedition: search }
    const { battle } = prepareCombatEntry(player, action, encounter, search, catalog, null, ticks, new SimEventTail())
    return { battle, player, action }
  }
  const baseline = entry(plain).battle.enemies[0]
  const challenge = entry(equipped)
  const entered = challenge.battle.enemies[0]
  assert.equal(entered.hitpoints, baseline.hitpoints * 4)
  assert.equal(entered.stats.attackPower, baseline.stats.attackPower)
  assert.equal(entry(equipped, true).battle.enemies[0].hitpoints, baseline.hitpoints, '一人组队会话也不生效')
  challenge.player.state.traitIds = []
  challenge.action.expedition.enemies[0].state.hitpoints = entered.hitpoints * 0.75
  const restored = restoreCombatBattle(challenge.player, challenge.action, encounter, catalog).enemies[0]
  assert.equal(restored.stats.maxHitpoints, baseline.hitpoints * 4)
  assert.equal(restored.hitpoints, baseline.hitpoints * 3)

  const dungeon = catalog.dungeons.get('dungeon.qingyun-secret-gorge')
  const dungeonNode = { ...node, nodeId: dungeon.nodeId, effects: {} }
  const request = {
    formatVersion: 1, nodeId: dungeon.nodeId, dungeonId: dungeon.id, repeatCount: 1, difficulty: 0,
    durationSeconds: 3600, seed: '20261126',
    environment: { formatVersion: 1, gameDataFingerprint: catalog.fingerprint, capturedAtUnixSeconds: unix, nodes: [dungeonNode] },
  }
  const strong = {
    realmLevel: 25, hitpoints: 50_000, maxHitpoints: 50_000, manapoints: 10_000, maxManapoints: 10_000,
    equipment: ['pogang-sword', 'xuanjia-guard', 'chijin-helmet', 'liegang-armor', 'tafeng-pants', 'shouya-pendant']
      .map(id => ({ itemId: `equipment.${id}`, enhancementLevel: 15 })),
    abilitySlots: [{ abilityId: null, level: 1 }, { abilityId: 'ability.pojun', level: 30 }],
    coreAttributes: Object.fromEntries(Object.keys(plain.coreAttributes).map(k => [k, catalog.realmProgression.rootExpToNextFor(381) + 1e12])),
  }
  const normalRun = runSimulation({ ...request, members: [{ ...plain, ...strong }] }, catalog)
  const hardRun = runSimulation({ ...request, members: [{ ...equipped, ...strong }] }, catalog)
  assert.equal(normalRun.dungeonSummary.clearedRuns, 1)
  assert.equal(hardRun.dungeonSummary.clearedRuns, 1)
  const [normal, hard] = [normalRun.members[0], hardRun.members[0]]
  assert.equal(hard.combatExperience, normal.combatExperience)
  assert.deepEqual(hard.rootExp, normal.rootExp)
  assert.deepEqual(hard.items, normal.items)
  const clearExp = resolveDungeonClearRewards(catalog, dungeon, 0, strong.realmLevel).experience * dungeonTotalRewardMultiplier(0)
  close(hard.lifetimeExperience - normal.lifetimeExperience, 1.5 * (normal.combatExperience - clearExp))
})

test('第 27 轮回归：擎天附伤直伤散剑意与锁 1 血零伤禁幽灵事件、同刻双极阵亡拦截及战斗相位增量回血', async () => {
  const { completeResourceRegeneration } = await import('./resourceBoundaries.ts')
  // 1) 主段 0 伤（高固定物防减免）但擎天之怒附伤 > 0 时必须计为造成直伤并散去剑意；欲速则不达锁 1 血 0 伤不推幽灵事件
  const attackerStats = {
    ...fixture({ traits: [TraitIds.Qingtianzhinu, TraitIds.Haste], defense: 200, magicResistance: 200 }).stats,
    attackPower: 1,
  }
  const wallStats = {
    ...fixture().stats,
    hitpoints: 500,
    maxHitpoints: 500,
    fixedPhysicalDamageReduction: 5,
  }
  const battle = CombatEncounterState.createSymmetric('qt-jianyi', 3n, [{ stats: attackerStats, skills: [] }], [{ stats: wallStats, skills: [] }])
  const a = battle.sideA[0]
  const b = battle.sideB[0]
  a.setBuff({ ...buff(BuffIds.QingtianRage, BuffEffectChannel.AttackPowerPostRatio, 0), effects: null, stacks: 5, resetOnWave: true })
  a.setBuff({ ...buff(BuffIds.Jianyi, BuffEffectChannel.AttackPowerPostRatio, 0.3), stacks: 2, resetOnWave: true })
  a.nextAttackAtSeconds = 0.5
  b.nextAttackAtSeconds = 100
  const step1 = advanceCombatTo(battle, 0.5)
  assert.ok(step1.events.some(e => e.abilityId === TraitIds.Qingtianzhinu && e.damage > 0))
  assert.equal(a.buffStacks(BuffIds.Jianyi), 0)

  const immuneWall = CombatEncounterState.createSymmetric(
    'qt-zero-both',
    3n,
    [{ stats: attackerStats, skills: [] }],
    [{ stats: { ...wallStats, fixedPhysicalDamageReduction: 500 }, skills: [] }],
  )
  immuneWall.sideA[0].setBuff({ ...buff(BuffIds.QingtianRage, BuffEffectChannel.AttackPowerPostRatio, 0), effects: null, stacks: 5, resetOnWave: true })
  immuneWall.sideA[0].setBuff({ ...buff(BuffIds.Jianyi, BuffEffectChannel.AttackPowerPostRatio, 0.3), stacks: 2, resetOnWave: true })
  immuneWall.sideA[0].nextAttackAtSeconds = 0.5
  immuneWall.sideB[0].nextAttackAtSeconds = 100
  const step2 = advanceCombatTo(immuneWall, 0.5)
  assert.equal(step2.events.filter(e => e.abilityId === TraitIds.Qingtianzhinu).length, 0)
  assert.equal(immuneWall.sideA[0].buffStacks(BuffIds.Jianyi), 2)

  // 2) 同刻波次施放双极转换同拍被击杀：波末不得向已阵亡施法者写入双极 Buff
  const yinSkill = catalog.abilities.get('ability.shuangji-yin')
  const fragile = { ...fixture({ attackPower: 300 }).stats, hitpoints: 10, maxHitpoints: 10, manapoints: 5000, maxManapoints: 5000 }
  const killer = { ...fixture({ attackPower: 5000 }).stats }
  const waveBattle = CombatEncounterState.createSymmetric(
    'conv-die-same-tick',
    5n,
    [{ stats: fragile, skills: [slot(yinSkill)] }],
    [{ stats: killer, skills: [] }],
  )
  decideInitialActions(waveBattle)
  waveBattle.sideB[0].nextAttackAtSeconds = waveBattle.sideA[0].nextAttackAtSeconds
  advanceCombatTo(waveBattle, waveBattle.sideA[0].nextAttackAtSeconds)
  assert.equal(waveBattle.sideA[0].isAlive, false)
  assert.equal(waveBattle.sideA[0].buffStacks(BuffIds.ShuangjiYin), 0)

  // 3) 战斗相位 completeResourceRegeneration 按增量叠加而非用旧顶层血蓝硬覆盖 expedition
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: {}, usages: [] }
  const player = createSimPlayerRuntime(restoreToState(createDefaultProfile(catalog), 0, nodeId, node, catalog, 1_700_000_000))
  const maxHp = player.state.maxHitpoints
  const beforeTopHp = Math.max(10, Math.floor(maxHp * 0.8))
  const expStartHp = Math.max(5, Math.floor(maxHp * 0.3))
  player.state.hitpoints = beforeTopHp
  player.actions.push({
    id: 'act-regen',
    actionId: 'combat.hunt-qi-beast',
    repeatCount: 1,
    remainingRepeats: 1,
    completedRepeats: 0,
    progressSeconds: 0,
    status: 1,
    difficulty: 0,
    pvpEnabled: false,
    dungeonRestartOnWipe: false,
    participation: null,
    expedition: {
      encounterId: 'encounter.yunxi-beast',
      phase: CombatExpeditionPhase.Combat,
      phaseElapsedSeconds: 0,
      phaseDurationSeconds: 0,
      seed: 1n,
      battleElapsedSeconds: 2,
      playerHitpoints: expStartHp,
      playerManapoints: 10,
      playerNextAttackAtSeconds: 1,
      playerAttackCount: 0,
      playerThreat: 0,
      outcome: 0,
      waveNumber: 1,
      enemies: [],
      allies: null,
      selfIndex: 0,
      playerRespawnAtSeconds: null,
      playerState: null,
      duelSeekFailed: false,
      recentEvents: null,
    },
  })
  completeResourceRegeneration(player, catalog, 5.0)
  assert.ok(player.actions[0].expedition.playerHitpoints >= expStartHp)
  assert.ok(player.actions[0].expedition.playerHitpoints < beforeTopHp, '战斗相位应按增量累加而非覆盖为旧顶层血量')
  close(player.state.hitpoints, player.actions[0].expedition.playerHitpoints)

  // 4) 搜寻窗口终点零秒入战（血气化盾扣至 20%）同步顶层气血且不把转盾气血误计为搜寻缺口，无条件止血散不回退战内气血
  const { advanceSimulationTo } = await import('./simulationEngine.ts')
  const xqEncounter = catalog.encounters.get(catalog.worldNodes.get(nodeId).encounterIds[0])
  const xqProfile = {
    ...createDefaultProfile(catalog),
    realmLevel: 60,
    traitIds: [TraitIds.Xueqihuadun],
    unlockedTraits: [{ id: TraitIds.Xueqihuadun, level: 1, exp: 0 }],
    autoUseSlots: [{ slotIndex: 0, actionType: 'combat', itemId: 'item.zhixue-powder', threshold: 1, enabled: true, group: 'potion', cooldownUntilUnixSeconds: 0, remainingDurationSeconds: 0 }],
    assets: [{ itemId: 'item.zhixue-powder', variant: '', quantity: 2 }],
  }
  const startTicks = ticksFromUnixSeconds(1_700_000_000)
  const xqState = restoreToState(xqProfile, 0, nodeId, node, catalog, 1_700_000_000)
  xqState.autoUseSlots = [{ slotIndex: 0, actionType: 'combat', itemId: 'item.zhixue-powder', threshold: 1, enabled: true, group: 'potion', cooldownUntilUnixSeconds: 0, remainingDurationSeconds: 0 }]
  xqState.hitpoints = xqState.maxHitpoints
  xqState.manapoints = xqState.maxManapoints
  xqState.lastSimulatedAtTicks = startTicks
  const xqPlayer = createSimPlayerRuntime(xqState)
  const xqAction = {
    id: 'sim:solo:xq',
    actionId: 'combat.hunt-qi-beast',
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: 1,
    completedRepeats: 0,
    progressSeconds: 0,
    status: ActionQueueStatus.Running,
    expedition: null,
    participation: null,
  }
  xqPlayer.actions.push(xqAction)
  xqAction.expedition = createCombatSearchState(xqPlayer, xqEncounter, CombatExpeditionPhase.InitialSearch, catalog, 0, 77n)
  const { assetKeyString } = await import('./simulationState.ts')
  const wallet = new Map([[assetKeyString('item.zhixue-powder', ''), 2]])
  const enteredTicks = addSecondsExactTicks(startTicks, xqAction.expedition.phaseDurationSeconds)
  advanceSimulationTo(xqPlayer, enteredTicks, catalog, wallet)
  assert.equal(xqAction.expedition.phase, CombatExpeditionPhase.Combat)
  close(xqAction.expedition.playerHitpoints, xqPlayer.state.maxHitpoints * 0.2)
  close(xqPlayer.state.hitpoints, xqAction.expedition.playerHitpoints)
  const pillRes = advanceSimulationTo(xqPlayer, addSecondsExactTicks(enteredTicks, 0.05), catalog, wallet)
  assert.ok(pillRes.assetDeltas.some(d => d.itemId === 'item.zhixue-powder' && (d.quantityDelta ?? d.quantity) === -1))
  assert.ok(xqPlayer.state.buffs.some(b => b.buffId === 'buff.zhixue'))
  assert.ok(xqPlayer.state.hitpoints < xqPlayer.state.maxHitpoints * 0.5)
  close(xqPlayer.state.hitpoints, xqAction.expedition.playerHitpoints)
})

test('GA-FIX-20261209-15: TS 普通讨伐有限轮次归零时按 loopEnabled 离队或重置第 1 波搜寻', async () => {
  const { advanceSimulationTo } = await import('./simulationEngine.ts')
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: {}, usages: [] }
  const encounter = catalog.encounters.get(catalog.worldNodes.get(nodeId).encounterIds[0])
  assert.ok(encounter)
  const startTicks = ticksFromUnixSeconds(1_700_000_000)

  const runSingleWave = (loopEnabled) => {
    const profile = { ...createDefaultProfile(catalog), realmLevel: 30 }
    const state = restoreToState(profile, 0, nodeId, node, catalog, 1_700_000_000)
    state.loopEnabled = loopEnabled
    state.hitpoints = state.maxHitpoints
    state.manapoints = state.maxManapoints
    state.lastSimulatedAtTicks = startTicks
    const player = createSimPlayerRuntime(state)
    const action = {
      id: `sim:finite:${loopEnabled}`,
      actionId: 'combat.hunt-qi-beast',
      difficulty: 0,
      pvpEnabled: false,
      remainingRepeats: 1,
      completedRepeats: 0,
      progressSeconds: 0,
      status: ActionQueueStatus.Running,
      expedition: null,
      participation: null,
    }
    player.actions.push(action)
    action.expedition = createCombatSearchState(player, encounter, CombatExpeditionPhase.InitialSearch, catalog, 0, 123n)
    let nowTicks = startTicks
    for (let step = 0; step < 30 && action.completedRepeats < 1; step += 1) {
      nowTicks = addSecondsExactTicks(nowTicks, 2)
      advanceSimulationTo(player, nowTicks, catalog)
    }
    assert.equal(action.completedRepeats, 1)
    return { player, action }
  }

  const nonLoop = runSingleWave(false)
  assert.equal(nonLoop.player.actions.length, 0, '非循环模式下 remainingRepeats 归零必须移出行动队列')
  assert.deepEqual(nonLoop.player.state.combatBuffCarry, [])

  const looped = runSingleWave(true)
  assert.equal(looped.player.actions.length, 1, '循环模式下 remainingRepeats 归零必须保留在队列中继续搜寻')
  assert.equal(looped.action.expedition.phase, CombatExpeditionPhase.Search)
  assert.equal(looped.action.expedition.waveNumber, 1)
})

test('GA-FIX-20261209-17: 多行动循环轮转清空跨战 combatBuffCarry 与 soloConversionCarry 并还原初始轮次与递增版本号', async () => {
  const { advanceSimulationTo } = await import('./simulationEngine.ts')
  const nodeId = 'node.yunxi-village'
  const node = { nodeId, buildings: [], effects: {}, usages: [] }
  const encounter = catalog.encounters.get(catalog.worldNodes.get(nodeId).encounterIds[0])
  const startTicks = ticksFromUnixSeconds(1_700_000_000)
  const profile = { ...createDefaultProfile(catalog), realmLevel: 30 }
  const state = restoreToState(profile, 0, nodeId, node, catalog, 1_700_000_000)
  state.loopEnabled = true
  state.hitpoints = state.maxHitpoints
  state.manapoints = state.maxManapoints
  state.lastSimulatedAtTicks = startTicks
  const carryBattle = CombatEncounterState.create('carry-seed', 1n, fixture(), [fixture()])
  carryBattle.player.setBuff({ ...buff('buff.test-cross-carry', BuffEffectChannel.AttackPower, 50), expiresAtSeconds: 120, resetOnWave: false })
  state.combatBuffCarry = combatBuffsFromCombatant(carryBattle.player, 0)
  const convBattle = CombatEncounterState.create('conv-seed', 1n, fixture(), [fixture()])
  convBattle.player.setBuff({ ...buff(BuffIds.ShuangjiYang), effects: null, expiresAtSeconds: 120, resetOnWave: false })
  const conversionCarry = combatBuffsFromCombatant(convBattle.player, 0)
  const player = createSimPlayerRuntime(state)
  const first = {
    id: 'sim:multi:first',
    actionId: 'combat.hunt-qi-beast',
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: 2,
    completedRepeats: 0,
    progressSeconds: 0,
    status: ActionQueueStatus.Running,
    expedition: null,
    participation: null,
  }
  const second = {
    id: 'sim:multi:second',
    actionId: 'combat.hunt-qi-beast',
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: 1,
    completedRepeats: 0,
    progressSeconds: 0,
    status: ActionQueueStatus.Pending,
    expedition: null,
    participation: null,
  }
  player.actions.push(first, second)
  first.expedition = {
    ...createCombatSearchState(player, encounter, CombatExpeditionPhase.InitialSearch, catalog, 0, 321n),
    soloConversionCarry: conversionCarry,
  }
  let nowTicks = startTicks
  for (let step = 0; step < 60 && first.completedRepeats < 2; step += 1) {
    nowTicks = addSecondsExactTicks(nowTicks, 2)
    advanceSimulationTo(player, nowTicks, catalog)
  }
  assert.equal(first.completedRepeats, 2)
  assert.equal(player.actions[0].id, 'sim:multi:second', '首行动完成 2 轮后必须轮转新队首并激活')
  assert.equal(player.actions[0].status, ActionQueueStatus.Running)
  assert.equal(player.actions[1].id, 'sim:multi:first')
  assert.equal(player.actions[1].remainingRepeats, 2, '未预填 repeatCount 时也应捕获并还原初始有限轮次 2')
  assert.deepEqual(player.state.combatBuffCarry, [], '多行动轮转离队首必须清空跨战 combatBuffCarry')
  assert.equal(player.actions[1].expedition.soloConversionCarry, null, '多行动轮转离队首必须清空 soloConversionCarry')
})

test('GA-FIX-20261210-07: 单位阵亡时立即清除擎天与擎天之怒 Buff（即时伤害与同刻波次双路径）', async () => {
  const { SimultaneousCombatWave } = await import('./simultaneousWave.ts')

  // 1) applyCombatDamage 致死一击清除目标擎天系列 Buff
  const qingtianStats = {
    ...fixture({ hitpoints: 20, maxHitpoints: 500, traits: [TraitIds.Qingtianzhinu], traitLevels: { [TraitIds.Qingtianzhinu]: 1 } }).stats,
  }
  const killerStats = { ...fixture({ attackPower: 500, accuracy: 5000 }).stats }
  const directBattle = CombatEncounterState.create(
    'qt-lethal-direct',
    11n,
    { stats: qingtianStats, skills: [] },
    [{ stats: killerStats, skills: [] }],
  )
  directBattle.player.setBuff({ ...buff(BuffIds.Qingtian, BuffEffectChannel.AttackPowerPostRatio, 0), stacks: 4, resetOnWave: true })
  directBattle.player.setBuff({ ...buff(BuffIds.QingtianRage, BuffEffectChannel.AttackPowerPostRatio, 0), stacks: 1, resetOnWave: true })
  applyCombatDamage(directBattle, directBattle.enemies[0], directBattle.player, 1000)
  assert.equal(directBattle.player.isAlive, false)
  assert.equal(directBattle.player.buffStacks(BuffIds.Qingtian), 0)
  assert.equal(directBattle.player.buffStacks(BuffIds.QingtianRage), 0)

  // 2) SimultaneousCombatWave.commit 同刻致死清除阵亡单位擎天系列 Buff
  const symBattle = CombatEncounterState.createSymmetric(
    'qt-lethal-wave',
    12n,
    [{ stats: { ...qingtianStats, hitpoints: 15 }, skills: [] }],
    [{ stats: killerStats, skills: [] }],
  )
  symBattle.sideA[0].setBuff({ ...buff(BuffIds.Qingtian, BuffEffectChannel.AttackPowerPostRatio, 0), stacks: 3, resetOnWave: true })
  symBattle.sideA[0].setBuff({ ...buff(BuffIds.QingtianRage, BuffEffectChannel.AttackPowerPostRatio, 0), stacks: 1, resetOnWave: true })
  const waveEvents = []
  const wave = new SimultaneousCombatWave(0)
  wave.recordDamage(symBattle.sideB[0], symBattle.sideA[0], 1000, false)
  wave.commit(symBattle, waveEvents)
  assert.equal(symBattle.sideA[0].isAlive, false)
  assert.equal(symBattle.sideA[0].buffStacks(BuffIds.Qingtian), 0)
  assert.equal(symBattle.sideA[0].buffStacks(BuffIds.QingtianRage), 0)
})
