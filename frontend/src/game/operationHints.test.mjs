import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
const { skillRisks, triggerConflict, movedBlocker, queueRisk, isHealingSkill } = await import('./operationHints.ts')

test('甘露按持续回春识别，生机绽放只排除已转为攻击的直接治疗', () => {
  const traits = ['trait.shengjizhanfang']
  assert.equal(isHealingSkill({ buff: { hpRegenPerSecond: 1 } }, traits), true)
  assert.equal(isHealingSkill({ effectType: 'heal' }, traits), false)
  assert.equal(isHealingSkill({ effectType: 'heal' }), true)
})

const hp = (comparator, value, extra) => ({ dependency: 'self', condition: 'current-hp', comparator, value, ...extra })
test('矛盾检查遵守且组边界、严格不等号与服务端等值容差', () => {
  const left = hp('less-than', 30)
  const check = (...rules) => triggerConflict(rules, 1e-6)
  assert.deepEqual(check(left, hp('greater-than-equal', 30)), [0, 1])
  assert.equal(check(left, hp('equal', 30)), undefined)
  assert.equal(check(left, hp('greater-than', 70, { logic: 'or' })), undefined)
  assert.equal(check(left, hp('greater-than', 70, { dependency: 'target-enemy' })), undefined)
  const buff = hp('equal', 0, { condition: 'buff-stacks', buffId: 'a' })
  assert.equal(check(buff, { ...buff, value: 1, buffId: 'b' }), undefined)
  assert.deepEqual(check(buff, { ...buff, value: 1 }), [0, 1])
  const cast = { condition: 'casting-ability', comparator: 'is-active', dependency: 'target-enemy', abilityId: 'skill' }
  assert.deepEqual(check(cast, { ...cast, comparator: 'is-inactive-hold-basic' }), [0, 1])
  assert.equal(check(cast, { ...cast, comparator: 'is-inactive', abilityId: 'other' }), undefined)
})

test('藏锋识别无攻击与留一组合；显式无条件覆盖默认，治疗转攻击不误判', () => {
  const abilities = [
    { abilityId: 'strike', damageRatio: 1, defaultTriggers: [hp('greater-than', 1, { dependency: 'target-enemy' })] },
    { abilityId: 'heal', effectType: 'heal' }, { abilityId: 'yin', attackConversion: 'yin' }, { abilityId: 'yang', attackConversion: 'yang' },
    { abilityId: 'buff', buff: { basicAttackBonusPoints: 2 } },
  ]
  const traits = ['trait.cangfeng', 'trait.yusuzebuda']
  const build = { traits, slots: [null, 'strike'] }
  assert.equal(skillRisks(build, abilities).lastHp, true)
  assert.equal(skillRisks({ ...build, conditions: { strike: [] } }, abilities).lastHp, false)
  assert.equal(skillRisks({ traits, slots: ['heal'] }, abilities).noAttack, true)
  assert.equal(skillRisks({ traits: [...traits, 'trait.shengjizhanfang'], slots: ['heal'] }, abilities).noAttack, false)
  assert.equal(skillRisks({ slots: ['yin', 'yang'] }, abilities).conversion, true)
  assert.equal(skillRisks({ slots: ['buff'] }, abilities).basic, true)
  assert.equal(skillRisks({ slots: [], traits: ['trait.liushuixian', 'trait.wenguzhixin'] }, abilities).pipeline, true)
})

test('追加、插队、循环与重排只识别实际无限项，不把组队占位当无限行动', () => {
  const a = { entryId: 'a', remainingRepeats: 2 }, b = { entryId: 'b', remainingRepeats: -1 }
  const queue = { entries: [a, b] }
  assert.equal(queueRisk(queue, {}).blocker, b)
  assert.equal(queueRisk(queue, { priority: true }), undefined)
  assert.equal(queueRisk(queue, { priority: true, repeatCount: -1 }).kind, 'blocked')
  assert.equal(queueRisk({ ...queue, loopEnabled: true }, {}).kind, 'loop')
  assert.equal(queueRisk({ entries: [{ ...b, participation: {} }] }, {}), undefined)
  assert.equal(movedBlocker(queue, 'a', 1), b)
  assert.equal(movedBlocker(queue, 'b', -1), b)
  assert.equal(movedBlocker({ entries: [b, a] }, 'b', 1), undefined)
})

test('异地检测考虑目的地、可原地执行和自动赶路，暂停提示不依赖地点', () => {
  const queue = { entries: [] }, edit = { anchorNodeId: 'b' }
  assert.equal(queueRisk(queue, edit, 'a', { availableNodeIds: ['b'] }).kind, 'remote')
  assert.equal(queueRisk(queue, edit, 'a', { availableNodeIds: ['a', 'b'] }), undefined)
  assert.equal(queueRisk({ entries: [{ travelDestinationNodeId: 'b' }] }, edit, 'a'), undefined)
  assert.equal(queueRisk({ ...queue, autoTravelEnabled: true }, edit, 'a'), undefined)
  assert.equal(queueRisk({ ...queue, paused: true }, {}).kind, 'paused')
})
