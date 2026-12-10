import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const {
  arePresetConfigsEqual,
  areTriggerListsEqual,
  captureCurrentLoadoutPresetConfig,
  configForSave,
} = await import('./loadoutPresets.ts')

describe('loadoutPresets', () => {
  it('抓取当前装配时正确映射槽位与过滤锁定装备，且释放条件默认保持不修改', () => {
    const equipmentById = new Map([
      ['equipment.blade', { slot: 'weapon' }],
      ['equipment.coat', { slot: 'armor' }],
    ])
    const captured = captureCurrentLoadoutPresetConfig({
      combat: {
        staminaLevel: 1,
        meridiansLevel: 1,
        attackLevel: 1,
        boneLevel: 1,
        agilityLevel: 1,
        consciousnessLevel: 1,
        equipment: [
          { itemId: 'equipment.blade', enhancementLevel: 3 },
          { itemId: 'equipment.coat', enhancementLevel: 0 },
        ],
        abilitySlots: [
          { abilityId: 'ability.internal-1', level: 5 },
          { abilityId: 'ability.spell-1', level: 2 },
          { abilityId: 'item.talisman.fire', level: 1 },
        ],
        abilityTriggers: {
          'ability.spell-1': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 50 }],
          'ability.unused': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 80 }],
        },
        consumableTriggers: {
          'item.pill.heal': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 70 }],
          'item.talisman.fire': [],
          'item.unused': [],
        },
      },
      equipmentById,
      traitIds: ['trait.fufatianming'],
      abilitySlotCount: 5,
      autoUseSlots: {
        combat: [
          { itemId: 'item.pill.heal', quantity: 1, enabled: true, group: 'potion' },
          { itemId: null, quantity: 1, enabled: false, group: 'potion' },
          { itemId: null, quantity: 1, enabled: false, group: 'potion' },
          { itemId: null, quantity: 1, enabled: false, group: 'general' },
          { itemId: 'item.pill.buff', quantity: 2, enabled: true, group: 'general' },
          { itemId: null, quantity: 1, enabled: false, group: 'general' },
        ],
        exploration: [
          { itemId: 'item.herb.tea', quantity: 1, enabled: true, group: 'general' },
        ],
      },
      availableEquipmentQuantity: (itemId) => (itemId === 'equipment.coat' ? 0 : 1),
    })

    assert.deepEqual(captured.equipment, [{ slot: 'weapon', itemId: 'equipment.blade', enhancementLevel: 3 }])
    assert.deepEqual(captured.abilitySlots, ['ability.internal-1', 'ability.spell-1', 'item.talisman.fire', null, null])
    assert.deepEqual(captured.traitIds, ['trait.fufatianming'])
    assert.deepEqual(captured.autoUseSlots, [
      { actionType: 'exploration', slotIndex: 0, group: 'general', itemId: 'item.herb.tea', quantity: 1, enabled: true },
      { actionType: 'combat', slotIndex: 0, group: 'potion', itemId: 'item.pill.heal', quantity: 1, enabled: true },
      { actionType: 'combat', slotIndex: 1, group: 'general', itemId: 'item.pill.buff', quantity: 2, enabled: true },
    ])
    // 导入当前装配不得拷贝玩家当前释放条件，避免后续改条件时被配装覆盖回去。
    assert.deepEqual(captured.abilityTriggers, {})
    assert.deepEqual(captured.consumableTriggers, {})
  })

  it('判断配装等价性时忽略尾部空术法槽、槽位顺序及无关触发条件，并区分不修改/无条件/自定义三态', () => {
    const a = {
      equipment: [
        { slot: 'armor', itemId: 'equipment.coat', enhancementLevel: 0 },
        { slot: 'weapon', itemId: 'equipment.blade', enhancementLevel: 2 },
      ],
      abilitySlots: ['ability.internal-1', 'ability.spell-1', null],
      traitIds: ['trait.a'],
      autoUseSlots: [],
      abilityTriggers: { 'ability.unused': [] },
    }
    const b = configForSave({
      equipment: [
        { slot: 'weapon', itemId: 'equipment.blade', enhancementLevel: 2 },
        { slot: 'armor', itemId: 'equipment.coat', enhancementLevel: 0 },
      ],
      abilitySlots: ['ability.internal-1', 'ability.spell-1'],
      traitIds: ['trait.a'],
      autoUseSlots: [],
      abilityTriggers: {},
    })
    assert.equal(arePresetConfigsEqual(a, b), true)
    assert.equal(arePresetConfigsEqual(a, { ...b, traitIds: [] }), false)
    // 不修改（缺键）与显式无条件（[]）在语义上必须区分
    assert.equal(arePresetConfigsEqual(b, { ...b, abilityTriggers: { 'ability.spell-1': [] } }), false)
  })

  it('areTriggerListsEqual 规范化依赖别名与布尔比较器数值差异', () => {
    assert.equal(
      areTriggerListsEqual(
        [{ dependency: 'target', condition: 'is-boss', comparator: 'is-active', value: 0 }],
        [{ dependency: 'target-enemy', condition: 'is-boss', comparator: 'is-active', value: 1 }],
      ),
      true,
    )
    assert.equal(
      areTriggerListsEqual(
        [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 50 }],
        [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 40 }],
      ),
      false,
    )
  })

  it('配装只改观察的技能也算未保存，不能直接应用旧条件', () => {
    const id = 'ability.heavy-slash'
    const rule = { dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-inactive-hold-basic',
      value: 0, abilityId: 'ability.tiangang-duanyue' }
    const before = { equipment: [], abilitySlots: [null, id], traitIds: [], autoUseSlots: [], abilityTriggers: { [id]: [rule] } }
    const after = { ...before, abilityTriggers: { [id]: [{ ...rule, abilityId: 'ability.gangqi-huti' }] } }
    assert.equal(arePresetConfigsEqual(before, after), false)
    assert.equal(areTriggerListsEqual(before.abilityTriggers[id], after.abilityTriggers[id]), false)

    // 依赖别名、布尔比较器阈值与缺省 null/undefined 在 canonicalConfig 中同样视为等价
    const aliasBefore = {
      equipment: [],
      abilitySlots: [null, id],
      traitIds: [],
      autoUseSlots: [],
      abilityTriggers: {
        [id]: [{ dependency: 'target', condition: 'is-boss', comparator: 'is-active', value: 1 }],
      },
    }
    const aliasAfter = {
      ...aliasBefore,
      abilityTriggers: {
        [id]: [{ dependency: 'target-enemy', condition: 'is-boss', comparator: 'is-active', value: 0, buffId: null, abilityId: null }],
      },
    }
    assert.equal(arePresetConfigsEqual(aliasBefore, aliasAfter), true)
  })
})
