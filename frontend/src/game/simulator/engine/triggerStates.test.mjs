import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGameDataCatalog } from './catalog.ts'
import { CombatEncounterState } from './combatModels.ts'
import { decideInitialActions } from './combatEngine.ts'
import { createCombatantStats } from './rules.ts'
import { evaluateTriggers } from './triggerEvaluator.ts'
import { CombatFactTracker, resolveTriggerListWakeMask, wakeMaskWakesOn } from './triggerWake.ts'
import { buildSimulatorCatalogPayload, readActionYieldBuff } from '../../../../../scripts/gen-simulator-catalog.mjs'

test('离线状态词表接受新丹药、合成的符箓命中状态和护盾', () => {
  const raw = buildSimulatorCatalogPayload()
  raw.rawItems['item.trigger-test-talisman'] = {
    name: '测试符',
    consumable: {
      usableInActionTypes: ['combat'],
      strike: { manaCostRatio: 0.1, flatDamage: 1, onHitBuff: { name: '符箓附加状态', durationSeconds: 3 } },
    },
  }
  raw.abilities['ability.test-heal'] = {
    id: 'ability.test-heal', effectType: 'heal', flatHealing: 1,
    buff: { buffId: 'buff.unreachable-heal', durationSeconds: 3 },
  }
  const { triggerBuffIds } = buildGameDataCatalog(raw)
  for (const id of ['buff.xuanyuan', 'buff.peiyuan', 'ability-buff:item.trigger-test-talisman', 'status.shield']) {
    assert.ok(triggerBuffIds.has(id), id)
  }
  assert.ok(!triggerBuffIds.has('buff.unreachable-heal'))
  assert.deepEqual(readActionYieldBuff({ kind: 'Buff', id: 'buff.action-test', name: '行动状态' }), {
    id: 'buff.action-test', name: '行动状态',
  })
  assert.equal(readActionYieldBuff({ kind: 'Item', buff: { buffId: 'buff.reference' } }), null)

  raw.abilities['ability.test-internal'] = { id: 'ability.test-internal', discipline: 'internal', buff: { buffId: 'status.shield' } }
  const monster = Object.values(raw.monsters)[0]
  monster.skills = [{ abilityId: 'ability.test-internal' }]
  assert.throws(() => buildGameDataCatalog(raw), /不能将内功.*装入施放槽/)
})

test('护盾由实时余额判断，离线唤醒不依赖 Buff 的增减', () => {
  const stats = createCombatantStats(1000, 50, 10, 1)
  const encounter = CombatEncounterState.createAllied('shield-rule', 51n, [{ stats }], 0, [{ stats }])
  const target = encounter.enemies[0]
  const tracker = new CombatFactTracker(encounter)
  const rules = [{ dependency: 'target-enemy', condition: 'buff-stacks', comparator: 'equal', value: 1, buffId: 'status.shield' }]
  const mask = resolveTriggerListWakeMask(rules, false)
  const matches = () => evaluateTriggers(rules, encounter.player, target, encounter.playerAllies, encounter.enemies, encounter.elapsedSeconds)

  assert.equal(matches(), false)
  target.shield = 250
  assert.equal(wakeMaskWakesOn(mask, tracker.advance(encounter), 0), true)
  assert.equal(matches(), true)
  assert.equal(target.buffs.length, 0)
  target.shield = 0
  assert.equal(wakeMaskWakesOn(mask, tracker.advance(encounter), 0), true)
  assert.equal(matches(), false)
})

test('有盾／破盾后，同刻技能起手不沿用事实增量汇总前的旧判定', () => {
  const stats = createCombatantStats(1000, 50, 10, 1)
  const ability = { id: 'ability.test', castMilliseconds: 1000 }
  for (const [before, after, requiredPresence] of [[0, 25, 1], [25, 0, 0]]) {
    const triggers = [{ dependency: 'target-enemy', condition: 'buff-stacks', comparator: 'equal', value: requiredPresence, buffId: 'status.shield' }]
    const encounter = CombatEncounterState.create('shield-decision', 51n, {
      stats, skills: [{ ability, abilityId: ability.id, level: 1, triggers }],
    }, [{ stats }])
    const target = encounter.enemies[0]
    target.shield = before
    new CombatFactTracker(encounter)
    decideInitialActions(encounter)
    assert.equal(encounter.player.pendingSkillIndex, -1)

    target.shield = after
    decideInitialActions(encounter)
    assert.equal(encounter.player.pendingSkillIndex, 0)
  }
})
