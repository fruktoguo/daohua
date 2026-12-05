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
})
