import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const {
  applyLoadoutPresetToSimulatorProfile,
  arePresetConfigsEqual,
  areTriggerListsEqual,
  captureCurrentLoadoutPresetConfig,
  configForSave,
  previewSustainedSlots,
  resolvePresetCandidateEquipment,
} = await import('./loadoutPresets.ts')

describe('loadoutPresets', () => {
  it('炼化顺位可独立保存、比较并从当前装配复制，缺省与 null 等价', async () => {
    const { DEFAULT_EQUIPMENT_STAT_ORDER } = await import('./equipmentStatOrder.ts')
    const order = [...DEFAULT_EQUIPMENT_STAT_ORDER].reverse()
    const captured = captureCurrentLoadoutPresetConfig({ equipmentById: new Map(), combat: null,
      autoUseSlots: null, traitIds: [], abilitySlotCount: 5, equipmentStatOrder: order })
    assert.deepEqual(captured.equipmentStatOrder, order)
    assert.notStrictEqual(captured.equipmentStatOrder, order)
    assert.equal(arePresetConfigsEqual(captured, { ...captured, equipmentStatOrder: [...order] }), true)
    assert.equal(arePresetConfigsEqual(captured, { ...captured, equipmentStatOrder: [...order].reverse() }), false)
    assert.equal(arePresetConfigsEqual({ ...captured, equipmentStatOrder: null }, { ...captured, equipmentStatOrder: undefined }), true)
  })
  it('载具与普通奇物共享预设分类，缺货时仅回退对应位置', () => {
    const ids = ['chengfengzhuye', 'chiyufeisuo', 'wenyuyaochu'].map(name => 'equipment.qiwu-' + name)
    const [leaf, shuttle, tool] = ids.map(itemId => ({ itemId, enhancementLevel: 0 }))
    const equipmentCatalog = ids.map((equipmentId, i) => ({ equipmentId, slot: 'qiwu',
      flatStats: i < 2 ? { travelSpeedPoints: 100 } : { consumableEffectPoints: 6 } }))
    const preset = { equipment: [shuttle, tool, leaf].map(item => ({ ...item, slot: 'qiwu' })) }
    const options = { preset, equipmentCatalog, currentEquipment: [leaf], realmLevel: 19 }
    assert.deepEqual(resolvePresetCandidateEquipment(options), [shuttle, tool])
    const inventory = [leaf, tool].map(item => ({ ...item, amount: 1 }))
    assert.deepEqual(resolvePresetCandidateEquipment({ ...options, inventory }), [leaf, tool])
  })

  it('强化预设仅原槽同物继承时长，不继承旧增效，留空即卸下', () => {
    const powder = { itemId: 'item.cuiling-powder', actionType: 'enhancement', slotIndex: 0, enabled: true }
    const current = [{ ...powder, remainingDurationSeconds: 120, consumableEffectPoints: 12 }]
    const select = (...autoUseSlots) => previewSustainedSlots('enhancement', current, { config: { autoUseSlots } })
    assert.deepEqual(select(powder), [{ ...powder, remainingDurationSeconds: 120 }])
    assert.equal(select({ ...powder, itemId: 'item.guling-sand' })[0].remainingDurationSeconds, 0)
    assert.deepEqual(select(), [])
  })

  it('抓取当前装配时正确映射槽位与过滤锁定装备，且释放条件默认保持不修改', () => {
    const equipmentById = new Map([
      ['equipment.blade', { slot: 'weapon' }],
      ['equipment.coat', { slot: 'armor' }],
    ])
    const captured = captureCurrentLoadoutPresetConfig({
      fabao: { fabaoEnhancementLevel: 7, fabaoItemId: 'item.fabao-sanshengjing', fabaoEnabled: false, jindanThreshold: -1, fabaoThreshold: 25, fabaoMana: 850 },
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

    assert.equal(captured.fabaoItemId, 'item.fabao-sanshengjing')
    assert.equal(captured.fabaoEnhancementLevel, 7)
    assert.equal(arePresetConfigsEqual(captured, { ...captured, fabaoEnhancementLevel: 0 }), false)
    assert.equal(captured.jindanThreshold, -1)
    assert.equal(captured.fabaoEnabled, false)
    assert.ok(!('fabaoMana' in captured))
    assert.equal(arePresetConfigsEqual(captured, { ...captured, fabaoThreshold: 60 }), false)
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

  it('applyLoadoutPresetToSimulatorProfile 执行两阶段回退、持续时长与冷却继承及触发条件交集收口', () => {
    const abilitiesCatalog = [
      { abilityId: 'ability.internal-1', discipline: 'internal', name: '吐纳术' },
      { abilityId: 'ability.spell-keep', discipline: 'spell', name: '青峰剑气' },
      { abilityId: 'ability.spell-new', discipline: 'spell', name: '火焰风暴' },
    ]
    const itemsCatalog = [
      {
        itemId: 'item.pill.heal-a',
        category: 'consumable',
        subCategory: 'pill',
        isContinuous: false,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 101,
        stackableSlotCount: 1,
      },
      {
        itemId: 'item.pill.heal-b',
        category: 'consumable',
        subCategory: 'pill',
        isContinuous: false,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 101,
        stackableSlotCount: 1,
      },
      {
        itemId: 'item.pill.keep',
        category: 'consumable',
        subCategory: 'pill',
        isContinuous: false,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 0,
        stackableSlotCount: 1,
      },
      {
        itemId: 'item.incense.buff',
        category: 'consumable',
        subCategory: 'incense',
        isContinuous: true,
        durationSeconds: 300,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 0,
        stackableSlotCount: 1,
      },
      {
        itemId: 'item.talisman.thunder',
        category: 'consumable',
        subCategory: 'talisman',
        isContinuous: false,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 202,
        stackableSlotCount: 1,
      },
      {
        itemId: 'item.talisman.thunder-2',
        category: 'consumable',
        subCategory: 'talisman',
        isContinuous: false,
        durable: false,
        usableBars: ['combat'],
        uniqueEffectType: 202,
        stackableSlotCount: 1,
      },
    ]

    const profile = {
      realmLevel: 30,
      traitIds: ['trait.fufatianming'],
      unlockedTraits: [{ id: 'trait.fufatianming', level: 1, exp: 0 }],
      equipment: [],
      abilityExperiences: {
        'ability.internal-1': 5000,
        'ability.spell-keep': 3000,
        'ability.spell-new': 1000,
      },
      abilitySlots: [
        { abilityId: 'ability.internal-1', level: 1 },
        { abilityId: 'ability.spell-keep', level: 1 },
        { abilityId: 'item.talisman.thunder', level: 1 },
        { abilityId: null, level: 1 },
        { abilityId: null, level: 1 },
      ],
      combatAutoUseSlots: [
        {
          actionType: 'combat',
          slotIndex: 0,
          group: 'potion',
          itemId: 'item.pill.heal-a',
          quantity: 5,
          enabled: true,
          remainingDurationSeconds: 0,
          cooldownUntilUnixSeconds: 1850,
        },
        {
          actionType: 'combat',
          slotIndex: 1,
          group: 'potion',
          itemId: 'item.pill.keep',
          quantity: 3,
          enabled: true,
          remainingDurationSeconds: 0,
          cooldownUntilUnixSeconds: 1620,
        },
        {
          actionType: 'combat',
          slotIndex: 0,
          group: 'general',
          itemId: 'item.incense.buff',
          quantity: 2,
          enabled: true,
          remainingDurationSeconds: 145,
          cooldownUntilUnixSeconds: 0,
        },
        {
          actionType: 'combat',
          slotIndex: 2,
          group: 'ability',
          itemId: 'item.talisman.thunder',
          quantity: 1,
          enabled: true,
          remainingDurationSeconds: 0,
          cooldownUntilUnixSeconds: 1990,
        },
      ],
      abilityTriggers: {
        'ability.internal-1': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 90 }],
        'ability.spell-keep': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 60 }],
      },
      consumableTriggers: {
        'item.pill.keep': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 45 }],
        'item.talisman.thunder': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 80 }],
      },
    }

    const presetConfig = {
      equipment: [],
      traitIds: ['trait.fufatianming'],
      // 槽 0 合法内功；槽 1 误塞内功应回退原槽 spell-keep；槽 2 换同 uniqueEffectType 的符箓应继承冷却；槽 3 留空
      abilitySlots: ['ability.internal-1', 'ability.internal-1', 'item.talisman.thunder-2', null, 'ability.spell-new'],
      autoUseSlots: [
        // 同 uniqueEffectType=101 换药应继承 1850 冷却
        { actionType: 'combat', group: 'potion', slotIndex: 0, itemId: 'item.pill.heal-b', quantity: 4, enabled: true },
        // 数量超 1_000_000 非法 -> 回退原槽 item.pill.keep（并继承其 1620 冷却，且不覆盖其触发条件）
        { actionType: 'combat', group: 'potion', slotIndex: 1, itemId: 'item.incense.buff', quantity: 1_000_001, enabled: true },
        // 同组同槽同持续物品 -> 保留剩余药效 145s
        { actionType: 'combat', group: 'general', slotIndex: 0, itemId: 'item.incense.buff', quantity: 2, enabled: true },
      ],
      abilityTriggers: {
        // 槽 0 内功与未被最终采纳的预设项不得覆写触发条件
        'ability.internal-1': [],
        'ability.spell-keep': [],
        'ability.spell-new': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 75 }],
      },
      consumableTriggers: {
        'item.pill.heal-b': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 35 }],
        'item.pill.keep': [],
        'item.incense.buff': [],
        'item.talisman.thunder-2': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 95 }],
      },
    }

    const next = applyLoadoutPresetToSimulatorProfile(
      profile,
      { id: 'preset-test', name: '测试配装', config: presetConfig },
      {
        equipment: [],
        abilities: abilitiesCatalog,
        items: itemsCatalog,
      },
    )

    assert.equal(next.abilitySlots[0].abilityId, 'ability.internal-1')
    assert.equal(next.abilitySlots[1].abilityId, 'ability.spell-keep', '预设槽 1 冲突失效时应两阶段回退原槽技能')
    assert.ok(next.abilitySlots[1].level > 1, '回退原槽技能时必须按 abilityExperiences 重算真实等级')
    assert.equal(next.abilitySlots[2].abilityId, 'item.talisman.thunder-2')
    assert.equal(next.abilitySlots[3].abilityId, null)
    assert.equal(next.abilitySlots[4].abilityId, 'ability.spell-new')

    const potion0 = next.combatAutoUseSlots.find(s => s.group === 'potion' && s.slotIndex === 0)
    const potion1 = next.combatAutoUseSlots.find(s => s.group === 'potion' && s.slotIndex === 1)
    const general0 = next.combatAutoUseSlots.find(s => s.group === 'general' && s.slotIndex === 0)
    const ability2 = next.combatAutoUseSlots.find(s => s.group === 'ability' && s.slotIndex === 2)
    assert.equal(potion0?.itemId, 'item.pill.heal-b')
    assert.equal(potion0?.cooldownUntilUnixSeconds, 1850, '同非零 uniqueEffectType 换药必须继承最大冷却时间戳')
    assert.equal(potion1?.itemId, 'item.pill.keep', '超 1_000_000 或非法物品槽必须回退原槽合法物品')
    assert.equal(potion1?.cooldownUntilUnixSeconds, 1620)
    assert.equal(general0?.remainingDurationSeconds, 145, '同组同槽同持续消耗品必须保留剩余持续秒数')
    assert.equal(ability2?.itemId, 'item.talisman.thunder-2')
    assert.equal(ability2?.cooldownUntilUnixSeconds, 1990, '术法槽符箓继承冷却 > 0 时必须写回 group=ability 冷却项')

    assert.equal(next.abilityTriggers['ability.internal-1'].length, 1, '槽 0 内功不得被预设 abilityTriggers 覆写')
    assert.equal(next.abilityTriggers['ability.spell-keep'].length, 1, '仅因回退保留的原技能不在预设请求集中，不得覆写触发条件')
    assert.equal(next.abilityTriggers['ability.spell-new'][0].value, 75)
    assert.equal(next.consumableTriggers['item.pill.keep'].length, 1, '未被预设请求而是回退保留的药品不得被覆写为空条件')
    assert.equal(next.consumableTriggers['item.pill.heal-b'][0].value, 35)
    assert.equal(next.consumableTriggers['item.talisman.thunder-2'][0].value, 95)
  })
})
