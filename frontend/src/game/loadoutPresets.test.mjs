import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { arePresetConfigsEqual, captureCurrentLoadoutPresetConfig, configForSave } from './loadoutPresets.ts'

describe('loadoutPresets', () => {
  it('正确抓取当前装配并映射战斗双组消耗品槽与过滤锁定装备', () => {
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
          'ability.spell-1': [{ dependency: 'self', condition: 'hp-percent', comparator: '<=', value: 50 }],
          'ability.unused': [{ dependency: 'self', condition: 'hp-percent', comparator: '<=', value: 80 }],
        },
        consumableTriggers: {
          'item.pill.heal': [{ dependency: 'self', condition: 'hp-percent', comparator: '<=', value: 70 }],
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
    assert.deepEqual(Object.keys(captured.abilityTriggers ?? {}), ['ability.spell-1'])
    assert.deepEqual(Object.keys(captured.consumableTriggers ?? {}).sort(), ['item.pill.heal', 'item.talisman.fire'])
  })

  it('判断配装等价性时忽略尾部空术法槽、槽位顺序及无关触发条件', () => {
    const a = {
      equipment: [
        { slot: 'armor', itemId: 'equipment.coat', enhancementLevel: 0 },
        { slot: 'weapon', itemId: 'equipment.blade', enhancementLevel: 2 },
      ],
      abilitySlots: ['ability.internal-1', null, null],
      traitIds: ['trait.a'],
      autoUseSlots: [],
      abilityTriggers: { 'ability.unused': [] },
    }
    const b = configForSave({
      equipment: [
        { slot: 'weapon', itemId: 'equipment.blade', enhancementLevel: 2 },
        { slot: 'armor', itemId: 'equipment.coat', enhancementLevel: 0 },
      ],
      abilitySlots: ['ability.internal-1'],
      traitIds: ['trait.a'],
      autoUseSlots: [],
      abilityTriggers: {},
    })
    assert.equal(arePresetConfigsEqual(a, b), true)
    assert.equal(arePresetConfigsEqual(a, { ...b, traitIds: [] }), false)
  })
})
