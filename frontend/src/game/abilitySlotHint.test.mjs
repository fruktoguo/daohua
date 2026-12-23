import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

const { earlyNoCooldownAbility } = await import('./ids.ts')

test('只提醒新装入前两个术法槽的无冷却技能，缺省冷却按零处理', () => {
  const abilities = [
    { abilityId: 'a' },
    { abilityId: 'b', cooldownMilliseconds: 0 },
    { abilityId: 'c', cooldownMilliseconds: 500 },
  ]
  const pick = (index, id, previous = null) => earlyNoCooldownAbility(abilities, index, previous, id)
  assert.equal(pick(1, 'a'), abilities[0])
  assert.equal(pick(2, 'b', 'a'), abilities[1])
  for (const index of [0, 3, undefined]) assert.equal(pick(index, 'a'), undefined)
  for (const id of ['a', 'c', 'item.talisman', null]) assert.equal(pick(1, id, 'a'), undefined)
})
