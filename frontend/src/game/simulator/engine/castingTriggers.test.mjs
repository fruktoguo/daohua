import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulatorCatalogPayload } from '../../../../../scripts/gen-simulator-catalog.mjs'
import { buildGameDataCatalog } from './catalog.ts'
import { advanceCombatTo, decideInitialActions } from './combatEngine.ts'
import { CombatEncounterState, CombatOutcome } from './combatModels.ts'
import { createCombatantStats } from './rules.ts'
import { evaluateTriggers } from './triggerEvaluator.ts'
import { CombatFactTracker, resolveTriggerListWakeMask, wakeMaskWakesOn } from './triggerWake.ts'
import { validateTriggerList } from './validator.ts'

const tiangang = 'ability.tiangang-duanyue'
const shield = 'ability.gangqi-huti'
const offense = 'ability.heavy-slash'
const catalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
const stats = { ...createCombatantStats(100_000, 20, 50, 1), maxManapoints: 500 }
const rule = (comparator, dependency = 'target-enemy', abilityId = tiangang) =>
  ({ condition: 'casting-ability', comparator, dependency, abilityId })
const slot = (abilityId, triggers) => ({ ability: catalog.abilities.get(abilityId), abilityId, level: 1, triggers })

test('离线模拟：天罡断岳读条可暂停普攻和受击叠层，仍释放罡气护体，结束恢复攻击', () => {
  const boss = catalog.monsters.get('enemy.zhenxu-guardian')
  const channel = boss.skills.find(skill => skill.abilityId === tiangang)
  for (const hold of [false, true]) {
    const battle = CombatEncounterState.create('read-tiangang', 7n, {
      stats,
      skills: [
        slot(offense, [rule(hold ? 'is-inactive-hold-basic' : 'is-inactive')]),
        slot(shield, [rule('is-active')]),
      ],
    }, [{ stats: boss.stats, skills: [channel] }])
    const target = battle.enemies[0]
    target.hitpoints *= 0.5
    decideInitialActions(battle)
    assert.equal(target.pendingSkillIndex, 0)
    const finish = target.nextAttackAtSeconds
    const during = advanceCombatTo(battle, finish - 0.01)
    assert.ok(during.events.some(e => e.attackerId === battle.player.id && e.abilityId === shield))
    assert.equal(during.events.some(e => e.attackerId === battle.player.id && !e.abilityId && e.targetId === target.id), !hold)
    assert.equal(target.buffStacks('buff.tiangang') > 0, !hold)
    const after = advanceCombatTo(battle, finish + 4)
    assert.ok(after.events.some(e => e.attackerId === target.id && e.abilityId === tiangang))
    assert.ok(after.events.some(e => e.attackerId === battle.player.id && e.abilityId === offense))
  }
})

test('只唤醒订阅的读条槽：自身换招、失去目标和终局不沿用旧吟唱', () => {
  const battle = CombatEncounterState.create('read-identity', 7n,
    { stats, skills: [slot(tiangang, []), slot(shield, [])] },
    [{ stats, skills: [slot(tiangang, [])] }])
  const caster = battle.player
  const target = battle.enemies[0]
  caster.pendingSkillIndex = 0
  target.pendingSkillIndex = 0
  const tracker = new CombatFactTracker(battle)
  const selfRule = rule('is-active', 'self')
  const selfMask = resolveTriggerListWakeMask([selfRule], false)
  const evalRule = (r, enemy = target) => evaluateTriggers([r], caster, enemy, battle.playerAllies, battle.enemies,
    battle.elapsedSeconds, battle.outcome === CombatOutcome.Running)
  assert.equal(evalRule(selfRule), true)
  assert.equal(evalRule(rule('is-inactive'), null), false)
  caster.pendingSkillIndex = 1
  assert.equal(wakeMaskWakesOn(selfMask, tracker.advance(battle), 0), true)
  assert.equal(evalRule(selfRule), false)
  assert.equal(evalRule(rule('is-active', 'self', shield)), true)
  battle.outcome = CombatOutcome.PlayerWon
  assert.equal(wakeMaskWakesOn(selfMask, tracker.advance(battle), 0), true)
  assert.equal(evalRule(rule('is-active', 'self', shield)), false)
})

test('离线档案限制技能词表与停普攻归属', () => {
  const validate = (r, allow = false) => validateTriggerList([r], catalog.triggerBuffIds, catalog.triggerCastingAbilityIds, allow)
  assert.doesNotThrow(() => validate(rule('is-active', 'self')))
  assert.doesNotThrow(() => validate(rule('is-inactive-hold-basic'), true))
  assert.throws(() => validate(rule('is-inactive-hold-basic')), /仅主动技能/)
  assert.throws(() => validate(rule('is-active', 'enemy')), /自身或目标/)
  assert.throws(() => validate(rule('is-active', 'self', 'ability.tuna-gong')), /有读条/)
  // casting-remaining-seconds 与 logic 校验边界
  assert.doesNotThrow(() => validate({ dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5, logic: 'or' }))
  assert.throws(() => validate({ dependency: 'enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5 }), /自身或目标/)
  assert.throws(() => validate({ dependency: 'self', condition: 'casting-remaining-seconds', comparator: 'is-active', value: 1.5 }))
  assert.throws(() => validate({ dependency: 'self', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: -0.5 }))
  assert.throws(() => validate({ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 50, logic: 'xor' }))
})

test('前端模拟同构：剩余读条时间支持普通与引导总时长，未读条/普攻/阵亡/终局恒为 false', () => {
  const leijie = 'ability.leijie'
  const battle = CombatEncounterState.create('casting-rem-eval', 13n,
    { stats, skills: [slot(tiangang, [])] },
    [{ stats, skills: [slot(tiangang, []), slot(leijie, [])] }])
  const caster = battle.player
  const target = battle.enemies[0]
  const evalTriggers = (triggers, elapsed = battle.elapsedSeconds, visible = battle.outcome === CombatOutcome.Running, enemy = target) =>
    evaluateTriggers(triggers, caster, enemy, battle.playerAllies, battle.enemies, elapsed, visible)

  const le15 = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5 }
  const lt15 = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than', value: 1.5 }
  const eq15 = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'equal', value: 1.5 }
  const le10 = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 10 }
  const eq0 = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'equal', value: 0 }

  // 1. 普通吟唱技能
  target.pendingSkillIndex = 0
  target.nextAttackAtSeconds = 5.0
  target.pendingActionDurationSeconds = 4.0
  assert.equal(evalTriggers([le15], 3.5), true)
  assert.equal(evalTriggers([lt15], 3.5), false)
  assert.equal(evalTriggers([eq15], 3.5), true)
  assert.equal(evalTriggers([le15], 3.4), false)

  // 2. 引导技能（雷劫 10 跳）：通过 buff.leijie 层数表示剩 4 跳、每跳 0.5s、当前跳剩 0.3s -> 总剩 1.8s
  target.pendingSkillIndex = 1
  const leijieBuff = {
    buffId: 'buff.leijie', expiresAtSeconds: 100, stacks: 4, name: '雷劫',
    resetOnWave: false, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null,
  }
  target.setBuff(leijieBuff)
  target.pendingActionDurationSeconds = 0.5
  target.nextAttackAtSeconds = 10.3
  assert.equal(evalTriggers([le15], 10.0), false)
  target.setBuff({ ...leijieBuff, stacks: 3 })
  target.nextAttackAtSeconds = 10.8
  assert.equal(evalTriggers([le15], 10.3), true)

  // 3. 严格红线：普攻、阵亡、脱战/终局、无目标一律返回 false
  target.pendingSkillIndex = -1
  target.replaceBuffs(null)
  assert.equal(evalTriggers([le10], 3.5), false)
  assert.equal(evalTriggers([eq0], 3.5), false)

  target.pendingSkillIndex = 0
  target.hitpoints = 0
  assert.equal(evalTriggers([le10], 3.5), false)

  target.hitpoints = 500
  assert.equal(evalTriggers([le10], 3.5, false), false)
  assert.equal(evalTriggers([le10], 3.5, true, null), false)
})

test('前端模拟同构：AND 优先级高于 OR 逻辑求值', () => {
  const battle = CombatEncounterState.create('and-or-eval', 17n, { stats, skills: [] }, [{ stats, skills: [] }])
  const caster = battle.player
  caster.hitpoints = caster.stats.maxHitpoints * 0.4
  caster.manapoints = caster.stats.maxManapoints * 0.8
  const evalTriggers = triggers => evaluateTriggers(triggers, caster, battle.enemies[0], battle.playerAllies, battle.enemies, 1, true)

  const t1 = { dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 50 }
  const f1 = { dependency: 'self', condition: 'current-hp-percentage', comparator: 'greater-than', value: 60 }
  const t2And = { dependency: 'self', condition: 'current-mana-percentage', comparator: 'greater-than-equal', value: 70, logic: 'and' }
  const f2And = { dependency: 'self', condition: 'current-mana-percentage', comparator: 'less-than', value: 50, logic: 'and' }
  const t2Or = { dependency: 'self', condition: 'current-mana-percentage', comparator: 'greater-than-equal', value: 70, logic: 'or' }
  const f2Or = { dependency: 'self', condition: 'current-mana-percentage', comparator: 'less-than', value: 50, logic: 'or' }

  // (F && T) || T -> true
  assert.equal(evalTriggers([f1, t2And, t2Or]), true)
  // T || (F && F) -> true
  assert.equal(evalTriggers([t1, f2Or, f2And]), true)
  // F || (T && F) -> false
  assert.equal(evalTriggers([f1, t2Or, f2And]), false)
  // (F && F) || (T && T) -> true
  assert.equal(evalTriggers([f1, f2And, t2Or, t2And]), true)
  // (T && F) || (F && T) -> false
  assert.equal(evalTriggers([t1, f2And, f2Or, t2And]), false)
})
