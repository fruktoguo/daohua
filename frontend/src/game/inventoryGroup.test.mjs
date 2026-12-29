import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

// 1. 读取 materials.json 配置
const materialsJsonPath = path.resolve(process.cwd(), 'config/game-data/items/materials.json')
const rawMaterials = JSON.parse(fs.readFileSync(materialsJsonPath, 'utf8'))

// 2. 编译 ids.ts 获得纯净 ESM 模块（mock 掉对 React/Zustand 的 i18n 目录依赖）
const tempOut = path.join(tmpdir(), `daohua-ids-test-${Date.now()}.mjs`)
await build({
  entryPoints: [path.resolve(process.cwd(), 'frontend/src/game/ids.ts')],
  bundle: true,
  format: 'esm',
  outfile: tempOut,
  logLevel: 'error',
  plugins: [
    {
      name: 'mock-i18n',
      setup(b) {
        b.onResolve({ filter: /i18n/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
        b.onLoad({ filter: /.*/, namespace: 'mock-i18n' }, () => ({
          contents: 'export const getT = () => (key) => key === "game.category.special" ? "特殊" : key; export const useT = () => (key) => key; export const hasTranslation = () => false;',
          loader: 'js',
        }))
      },
    },
  ],
})

const {
  resolveInventoryGroup,
  resolveItemCategoryLabel,
  resolveInventoryItemUnitPrice,
  prepareInventoryGroups,
  availableInventoryGroups,
  collectOccupiedEquipmentCounts,
  getOccupiedEquipmentCounts,
  resolveQueueEntryEnhancementLevel,
} = await import(pathToFileURL(tempOut).href)

// 测试完毕后清理临时文件
test.after(() => {
  try {
    fs.unlinkSync(tempOut)
  } catch {}
})

test('inventoryGroup: materials.json 中觉醒石配置为 category=special, subCategory=special, tier=5, isTradable=true', () => {
  const awakeningStone = rawMaterials.find(it => it.id === 'item.awakening-stone')
  assert.ok(awakeningStone, '觉醒石必须存在于 materials.json')
  assert.equal(awakeningStone.category, 'special', '觉醒石 category 必须为 special')
  assert.equal(awakeningStone.subCategory, 'special', '觉醒石 subCategory 必须为 special')
  assert.equal(awakeningStone.tier, 5, '觉醒石 tier 必须为 5 (天品)')
  assert.equal(awakeningStone.isTradable, true, '觉醒石 isTradable 必须为 true (坊市可交易)')
})

test('inventoryGroup: 觉醒石必须归入 important (重要) 分组', () => {
  const items = [
    { itemId: 'item.awakening-stone', kind: 'material', category: 'special' },
  ]
  const equipment = []

  // 配表加载后，category 为 special 归入 important
  const groupWithCatalog = resolveInventoryGroup('item.awakening-stone', items, equipment)
  assert.equal(groupWithCatalog, 'important', '配表加载后觉醒石应归入 important 分组')

  // 目录未加载或为空时，通过 itemId 兜底仍归入 important
  const groupFallback = resolveInventoryGroup('item.awakening-stone', [], equipment)
  assert.equal(groupFallback, 'important', '未加载配表时觉醒石应通过前置兜底归入 important 分组')
})

test('inventoryGroup: 命石配置为 special/可交易 且归入 important 分组', () => {
  const mingshi = rawMaterials.find(it => it.id === 'item.mingshi')
  assert.ok(mingshi, '命石必须存在于 materials.json')
  assert.equal(mingshi.category, 'special')
  assert.equal(mingshi.subCategory, 'special')
  assert.equal(mingshi.isTradable, true)
  assert.equal(resolveInventoryGroup('item.mingshi', [{ itemId: 'item.mingshi', kind: 'material', category: 'special' }], []), 'important')
  assert.equal(resolveInventoryGroup('item.mingshi', [], []), 'important')
})

test('inventoryGroup: 各大类物品分组判定正确', () => {
  const items = [
    { itemId: 'currency.spirit-stone', kind: 'currency', category: 'currency' },
    { itemId: 'item.gongde', kind: 'currency', category: 'currency' },
    { itemId: 'item.special-box', kind: 'resource', category: 'special' },
    { itemId: 'item.qi-gathering-pill', kind: 'consumable', category: 'consumable' },
    { itemId: 'item.ningxue-grass', kind: 'material', category: 'material' },
    { itemId: 'item.tome.heavy-slash', kind: 'consumable', category: 'manual' },
  ]
  const equipment = [
    { equipmentId: 'equipment.qingfeng-sword' },
  ]

  assert.equal(resolveInventoryGroup('currency.spirit-stone', items, equipment), 'important')
  assert.equal(resolveInventoryGroup('item.gongde', items, equipment), 'important')
  assert.equal(resolveInventoryGroup('item.special-box', items, equipment), 'important')
  assert.equal(resolveInventoryGroup('item.qi-gathering-pill', items, equipment), 'consumable')
  assert.equal(resolveInventoryGroup('equipment.qingfeng-sword', items, equipment), 'equipment')
  assert.equal(resolveInventoryGroup('item.tome.heavy-slash', items, equipment), 'manual')
  assert.equal(resolveInventoryGroup('item.fragment.heavy-slash', items, equipment), 'manual')
  assert.equal(resolveInventoryGroup('item.ningxue-grass', items, equipment), 'material')
})

test('inventoryGroup: resolveItemCategoryLabel 正确解析 special 品类标签', () => {
  const customT = (k) => k === 'game.category.special' ? '特殊' : k
  assert.equal(resolveItemCategoryLabel('special', customT), '特殊')
  assert.equal(resolveItemCategoryLabel('special'), '特殊')
})

test('inventoryGroup: resolveInventoryItemUnitPrice 正确解析不同品类单价', () => {
  const items = [
    { itemId: 'currency.spirit-stone', kind: 'currency', category: 'currency', sellPrice: 1 },
    { itemId: 'item.gongde', kind: 'currency', category: 'currency', sellPrice: 0 },
    { itemId: 'item.ningxue-grass', kind: 'material', category: 'material', sellPrice: 5 },
    { itemId: 'item.qi-gathering-pill', kind: 'consumable', category: 'consumable', sellPrice: 30 },
  ]
  const equipment = [
    { equipmentId: 'equipment.qingfeng-sword', sellPrice: 432 },
  ]

  // 灵石单价为 1
  assert.equal(resolveInventoryItemUnitPrice('currency.spirit-stone', null, items, equipment), 1)
  // 功德不可出售为 0
  assert.equal(resolveInventoryItemUnitPrice('item.gongde', null, items, equipment), 0)
  // 材料凝气草为 5
  assert.equal(resolveInventoryItemUnitPrice('item.ningxue-grass', null, items, equipment), 5)
  // 丹药聚气丹为 30
  assert.equal(resolveInventoryItemUnitPrice('item.qi-gathering-pill', null, items, equipment), 30)
  // 白板清风剑（+0）为 432
  assert.equal(resolveInventoryItemUnitPrice('equipment.qingfeng-sword', null, items, equipment), 432)
  // 强化 +1 清风剑有增值折算（大于白板 432）
  const pricePlus1 = resolveInventoryItemUnitPrice('equipment.qingfeng-sword', '+1', items, equipment)
  assert.ok(pricePlus1 > 432, `+1 售价 (${pricePlus1}) 应高于白板 (432)`)
})

test('inventoryGroup: 强化装备回收价按保护白名单最低回收价折算，不按白板价放大', () => {
  const items = [
    { itemId: 'item.guard-ore', kind: 'material', category: 'material', sellPrice: 10 },
    { itemId: 'item.pricey-guard', kind: 'material', category: 'material', sellPrice: 500 },
  ]
  const equipment = [
    { equipmentId: 'equipment.guarded-sword', sellPrice: 1000, enhanceProtectionItems: ['item.guard-ore', 'item.pricey-guard'] },
    { equipmentId: 'equipment.plain-sword', sellPrice: 1000 },
  ]

  // 白名单取最低价 10：+10 = round(1000 + 7.687*10 + 739) = 1816
  assert.equal(resolveInventoryItemUnitPrice('equipment.guarded-sword', '+10', items, equipment), 1816)
  // 未配置白名单按白板价代护：+10 = round(1000 + 7.687*1000 + 739) = 9426
  assert.equal(resolveInventoryItemUnitPrice('equipment.plain-sword', '+10', items, equipment), 9426)
})

test('inventoryGroup: 单价和分组总值共用同一条目，穿戴或强化锁变化时不重复估价', () => {
  const items = [
    { itemId: 'item.ningxue-grass', kind: 'material', category: 'material', sellPrice: 5 },
    { itemId: 'item.peach-wood', kind: 'material', category: 'material', sellPrice: 5 },
  ]
  const equipment = [
    { equipmentId: 'equipment.qingfeng-sword', sellPrice: 400 },
  ]

  // 背包物品列表：100个草（500灵石）+ 20个木头（100灵石）
  const bagItems = [
    { itemId: 'item.ningxue-grass', amount: 100 },
    { itemId: 'item.peach-wood', amount: 20 },
  ]
  const sorted = prepareInventoryGroups(bagItems, items, equipment, key => key)
  assert.equal(availableInventoryGroups(sorted, new Map())[0].totalValue, 600)

  // 装备组扣除占用测试：持有 2 件清风剑（400灵石/件），其中 1 件被占用（已穿戴）
  const eqBagItems = [
    { itemId: 'equipment.qingfeng-sword', amount: 2, variant: null },
  ]
  const occupiedCounts = new Map([
    ['equipment.qingfeng-sword#0', 1],
  ])
  // 仅剩余 1 件可用 -> 400
  const sortedEquipment = prepareInventoryGroups(eqBagItems, items, equipment, key => key)
  const [group] = availableInventoryGroups(sortedEquipment, occupiedCounts)
  assert.equal(group.totalValue, 400)
  assert.equal(group.entries[0].unitPrice, 400)
  assert.equal(group.entries[0].occupiedCount, 1)

  // 若 2 件全被占用 -> 0
  const allOccupiedCounts = new Map([
    ['equipment.qingfeng-sword#0', 2],
  ])
  assert.deepEqual(availableInventoryGroups(sortedEquipment, allOccupiedCounts), [])
  const [unlocked] = availableInventoryGroups(sortedEquipment, new Map())
  assert.equal(unlocked.totalValue, 800)
  assert.equal(unlocked.entries[0].occupiedCount, 0)
})

test('inventoryGroup: 品阶、强化、中文名与同名编号依次排序，缺失配表保留原物品，锁定仅扣同等级', () => {
  const catalog = [{ equipmentId: 'equipment.blade', tier: 3, sellPrice: 100 }]
  const bag = [
    { itemId: 'equipment.blade', name: '剑', amount: 1, tier: 1, variant: '+1' },
    { itemId: 'equipment.blade', name: '剑', amount: 3, variant: '+3' },
    { itemId: 'equipment.unlisted', name: '刀', amount: 2, tier: 2, variant: '+5' },
    { itemId: 'missing.z', name: '竹', amount: 3 },
    { itemId: 'missing.b', name: '安', amount: 1 },
    { itemId: 'missing.a', name: '安', amount: 2 },
    { itemId: 'missing.none', name: '不显示', amount: 0 },
  ]
  const original = structuredClone(bag)
  const sorted = prepareInventoryGroups(bag, [], catalog, key => key)
  const [equipment, material] = availableInventoryGroups(sorted, new Map([['equipment.blade#3', 2]]))
  assert.deepEqual(equipment.entries.map(entry => entry.locateKey), ['equipment.blade#3', 'equipment.blade#1', 'equipment.unlisted#5'])
  assert.deepEqual(equipment.entries.map(entry => entry.occupiedCount), [2, 0, 0])
  assert.equal(equipment.totalValue, equipment.entries[0].unitPrice + equipment.entries[1].unitPrice)
  assert.deepEqual(material.entries.map(entry => entry.item.itemId), ['missing.a', 'missing.b', 'missing.z'])
  assert.equal(material.totalValue, 0)
  assert.deepEqual(bag, original)
})

test('inventoryGroup: collectOccupiedEquipmentCounts 仅锁定已穿戴与装备强化，不误锁秘法队列目标', () => {
  const combatEquipment = [
    { itemId: 'equipment.pogang-sword', enhancementLevel: 7 },
  ]
  const queueEntries = [
    // 同属 enhancement 大类的三种秘法行动：化灵、分解、转化——绝不能被当成强化锁定扣减背包件数
    { actionId: 'secret_art.liquefy', type: 'enhancement', targetItemId: 'equipment.pogang-sword' },
    { actionId: 'secret_art.liquefy', type: 'enhancement', targetItemId: 'item.refined-copper' },
    { actionId: 'secret_art.disassemble', type: 'enhancement', targetItemId: 'equipment.pogang-sword', parameters: { initialLevel: 3 } },
    { actionId: 'secret_art.convert', type: 'enhancement', targetItemId: 'item.fragment.heavy-slash' },
    // 真正的装备强化队列：按当前追踪等级或 initialLevel 锁定 1 件
    { actionId: 'enhance.equipment', type: 'enhancement', targetItemId: 'equipment.qingfeng-sword', enhancementCurrentLevel: 2 },
    { actionId: 'enhance.equipment', type: 'enhancement', targetItemId: 'equipment.pogang-sword', parameters: { initialLevel: 4 } },
  ]

  const occupied = collectOccupiedEquipmentCounts(combatEquipment, queueEntries)
  // 穿戴的 +7 破罡剑被占 1 件；+0 与 +3 的破罡剑仅被秘法排队，占用必须为 0
  assert.equal(occupied.get('equipment.pogang-sword#7'), 1)
  assert.equal(occupied.get('equipment.pogang-sword#0') ?? 0, 0)
  assert.equal(occupied.get('equipment.pogang-sword#3') ?? 0, 0)
  // 秘法化灵/转化的材料与残卷占用必须为 0
  assert.equal(occupied.get('item.refined-copper#0') ?? 0, 0)
  assert.equal(occupied.get('item.fragment.heavy-slash#0') ?? 0, 0)
  // 真正的强化队列准确锁定对应变体
  assert.equal(occupied.get('equipment.qingfeng-sword#2'), 1)
  assert.equal(occupied.get('equipment.pogang-sword#4'), 1)

  // 缓存版返回一致结果
  const cached = getOccupiedEquipmentCounts(combatEquipment, queueEntries)
  assert.equal(cached.get('equipment.pogang-sword#0') ?? 0, 0)
  assert.equal(cached.get('equipment.pogang-sword#4'), 1)
})

test('inventoryGroup: resolveQueueEntryEnhancementLevel 正确回退 initialLevel 并夹紧边界', () => {
  assert.equal(resolveQueueEntryEnhancementLevel({ enhancementCurrentLevel: 5, parameters: { initialLevel: 2 } }), 5)
  assert.equal(resolveQueueEntryEnhancementLevel({ enhancementCurrentLevel: null, parameters: { initialLevel: 7 } }), 7)
  assert.equal(resolveQueueEntryEnhancementLevel({ enhancementCurrentLevel: undefined, parameters: { initialLevel: 3.9 } }), 3)
  assert.equal(resolveQueueEntryEnhancementLevel({ enhancementCurrentLevel: null, parameters: { initialLevel: -2 } }), 0)
  assert.equal(resolveQueueEntryEnhancementLevel({ enhancementCurrentLevel: 99 }), 20)
  assert.equal(resolveQueueEntryEnhancementLevel(null), 0)
})
