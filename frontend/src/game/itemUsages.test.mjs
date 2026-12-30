import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const tempOut = path.join(tmpdir(), `daohua-item-usages-test-${Date.now()}.mjs`)

await build({
  entryPoints: [path.resolve(process.cwd(), 'frontend/src/game/itemUsages.ts')],
  bundle: true,
  format: 'esm',
  outfile: tempOut,
  logLevel: 'error',
  define: {
    'import.meta.env': '{}',
  },
  plugins: [
    {
      name: 'mock-i18n-and-store',
      setup(b) {
        b.onResolve({ filter: /i18n$/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
        b.onResolve({ filter: /gameStore$/ }, args => ({ path: args.path, namespace: 'mock-store' }))

        b.onLoad({ filter: /.*/, namespace: 'mock-i18n' }, () => {
          const zhCNPath = path.resolve(process.cwd(), 'frontend/src/i18n/locales/zh-CN.ts').replace(/\\/g, '/')
          return {
            contents: `
              import { zhCN } from '${zhCNPath}';
              function getByPath(obj, pathParts) {
                let curr = obj;
                for (const part of pathParts) {
                  if (!curr) return undefined;
                  curr = curr[part];
                }
                return curr;
              }
              export const hasTranslation = () => true;
              const stableT = (key, params) => {
                const parts = key.split('.');
                const template = getByPath(zhCN, parts);
                if (typeof template !== 'string') return key;
                if (!params) return template;
                return template.replace(/\\{([^}]+)\\}/g, (_, paramKey) => {
                  return params[paramKey] !== undefined ? String(params[paramKey]) : '{' + paramKey + '}';
                });
              };
              export const getT = () => stableT;
              export const useT = getT;
            `,
            loader: 'js',
            resolveDir: path.resolve(process.cwd(), 'frontend/src/game'),
          }
        })

        b.onLoad({ filter: /.*/, namespace: 'mock-store' }, () => ({
          contents: `
            globalThis.__mockUsageState = {
              actions: [],
              buildings: [],
              equipment: [],
              items: [],
              encounters: [],
            };
            export const useGameStore = {
              getState: () => globalThis.__mockUsageState,
              setState: (next) => { globalThis.__mockUsageState = { ...globalThis.__mockUsageState, ...next }; },
            };
          `,
          loader: 'js',
        }))
      },
    },
  ],
})

const { resolveItemUsages } = await import(pathToFileURL(tempOut).href)
const setMockState = (next) => {
  globalThis.__mockUsageState = { ...globalThis.__mockUsageState, ...next }
}

test('resolveItemUsages: 反推技艺制造配方并按技艺门类与等级稳定排序，忽略隐藏行动', () => {
  setMockState({
    items: [
      { itemId: 'item.dark-iron', name: '乌铁', kind: 'material', category: 'material', level: 1, tier: 1 },
      { itemId: 'item.refined-iron', name: '百炼铁', kind: 'material', category: 'material', level: 2, tier: 1 },
      { itemId: 'item.cuiling-powder', name: '淬灵粉', kind: 'consumable', category: 'consumable', level: 5, tier: 1 },
    ],
    equipment: [
      { equipmentId: 'equipment.qingfeng-sword', name: '青锋剑', slot: 'weapon', tier: 1, level: 3 },
    ],
    encounters: [],
    buildings: [],
    actions: [
      {
        id: 'forge.qingfeng-sword',
        name: '青锋剑',
        type: 'alchemy',
        technique: 'forging',
        durationSeconds: 15,
        inputs: { 'item.dark-iron': 4 },
        yields: [{ kind: 'item', id: 'equipment.qingfeng-sword', amount: 1, per: 'repeat' }],
      },
      {
        id: 'alchemy.refine-cuiling-powder',
        name: '淬灵粉',
        type: 'alchemy',
        technique: 'alchemy',
        durationSeconds: 10,
        inputs: { 'item.dark-iron': 2 },
        yields: [{ kind: 'item', id: 'item.cuiling-powder', amount: 1, per: 'repeat' }],
      },
      {
        id: 'forge.hidden-debug',
        name: '隐藏配方',
        type: 'alchemy',
        technique: 'forging',
        hiddenFromCatalog: true,
        durationSeconds: 10,
        inputs: { 'item.dark-iron': 99 },
        yields: [{ kind: 'item', id: 'item.refined-iron', amount: 1, per: 'repeat' }],
      },
    ],
  })

  const usages = resolveItemUsages('item.dark-iron')
  assert.equal(usages.crafting.length, 2, '应过滤隐藏配方并命中 2 条技艺配方')
  // 炼丹排在炼器前面
  assert.equal(usages.crafting[0].techniqueKey, 'alchemy')
  assert.equal(usages.crafting[0].outputItemId, 'item.cuiling-powder')
  assert.equal(usages.crafting[0].inputAmount, 2)
  assert.equal(usages.crafting[1].techniqueKey, 'forging')
  assert.equal(usages.crafting[1].outputItemId, 'equipment.qingfeng-sword')
  assert.equal(usages.crafting[1].inputAmount, 4)
})

test('resolveItemUsages: 反推建筑材料、装备强化保护白名单与装备分解返材', () => {
  setMockState({
    items: [
      { itemId: 'item.dark-iron', name: '乌铁', kind: 'material', category: 'material', level: 1, tier: 1 },
      { itemId: 'item.demon-dan', name: '妖丹', kind: 'material', category: 'material', level: 12, tier: 2 },
      { itemId: 'item.beast-bone', name: '兽骨', kind: 'material', category: 'material', level: 1, tier: 1 },
      { itemId: 'currency.spirit-stone', name: '灵石', kind: 'currency', category: 'currency' },
    ],
    equipment: [
      {
        equipmentId: 'equipment.rongling-pendant',
        name: '融灵妖丹佩',
        slot: 'trinket',
        tier: 2,
        quality: 3,
        level: 12,
        enhanceProtectionItems: ['item.demon-dan'],
      },
      {
        equipmentId: 'equipment.qingfeng-sword',
        name: '青锋剑',
        slot: 'weapon',
        tier: 1,
        level: 1,
      },
    ],
    buildings: [
      {
        buildingId: 'building.forge-anvil',
        name: '炼器室',
        description: '',
        effect: '提升炼器速度',
        requiredRealmLevel: 19,
        group: 'production',
        materials: [{ itemId: 'item.dark-iron', quantity: 40 }],
      },
      {
        buildingId: 'building.alchemy-hearth',
        name: '丹房',
        description: '',
        effect: '提升炼丹速度',
        requiredRealmLevel: 1,
        group: 'production',
        materials: [{ itemId: 'item.dark-iron', quantity: 15 }],
      },
    ],
    actions: [
      {
        id: 'forge.qingfeng-sword',
        name: '青锋剑',
        type: 'alchemy',
        technique: 'forging',
        durationSeconds: 15,
        inputs: { 'item.dark-iron': 7, 'item.beast-bone': 1, 'currency.spirit-stone': 100 },
        yields: [{ kind: 'item', id: 'equipment.qingfeng-sword', amount: 1, per: 'repeat' }],
      },
      {
        id: 'forge.pogang-sword',
        name: '破罡剑',
        type: 'alchemy',
        technique: 'forging',
        durationSeconds: 20,
        inputs: { 'equipment.qingfeng-sword': 1, 'item.crimson-copper': 5 },
        yields: [{ kind: 'item', id: 'equipment.pogang-sword', amount: 1, per: 'repeat' }],
      },
    ],
    encounters: [],
  })

  // 建筑用途按解锁境界升序
  const ironUsages = resolveItemUsages('item.dark-iron')
  assert.equal(ironUsages.buildings.length, 2)
  assert.equal(ironUsages.buildings[0].buildingId, 'building.alchemy-hearth')
  assert.equal(ironUsages.buildings[0].quantity, 15)
  assert.equal(ironUsages.buildings[1].buildingId, 'building.forge-anvil')
  assert.equal(ironUsages.buildings[1].quantity, 40)

  // 强化保护白名单反查
  const danUsages = resolveItemUsages('item.demon-dan')
  assert.equal(danUsages.enhanceProtection.length, 1)
  assert.equal(danUsages.enhanceProtection[0].equipmentId, 'equipment.rongling-pendant')
  assert.equal(danUsages.enhanceProtection[0].tier, 3)

  // 装备分解返材反查（70% 向下取整、剔除返 0 辅材与货币）+ 无专用保护白名单时具备同类自护说明
  const swordUsages = resolveItemUsages('equipment.qingfeng-sword')
  assert.equal(swordUsages.disassembleMaterials.length, 1)
  assert.equal(swordUsages.disassembleMaterials[0].itemId, 'item.dark-iron')
  assert.equal(swordUsages.disassembleMaterials[0].recipeAmount, 4)
  assert.ok(swordUsages.generals.some(g => g.title.includes('护件')), '常规装备应包含同类强化护件说明')

  // 升炼装备递归展开前置底胚至原生材料，严禁出现前置 equipment.*
  setMockState({
    ...globalThis.__mockUsageState,
    equipment: [
      ...globalThis.__mockUsageState.equipment,
      { equipmentId: 'equipment.pogang-sword', name: '破罡剑', slot: 'weapon', tier: 2, level: 18 },
    ],
    items: [
      ...globalThis.__mockUsageState.items,
      { itemId: 'item.crimson-copper', name: '赤铜', kind: 'material', category: 'material', tier: 2 },
    ],
  })
  const upgradeSwordUsages = resolveItemUsages('equipment.pogang-sword')
  assert.equal(upgradeSwordUsages.disassembleMaterials.some(m => m.itemId.startsWith('equipment.')), false)
  assert.deepEqual(
    upgradeSwordUsages.disassembleMaterials.map(m => ({ itemId: m.itemId, recipeAmount: m.recipeAmount })),
    [
      { itemId: 'item.dark-iron', recipeAmount: 4 },
      { itemId: 'item.crimson-copper', recipeAmount: 3 },
    ],
  )
})

test('resolveItemUsages: 通用货币与特殊道具具备清晰通用用途说明', () => {
  setMockState({
    actions: [],
    buildings: [],
    equipment: [],
    items: [],
    encounters: [],
  })

  const stone = resolveItemUsages('currency.spirit-stone')
  assert.ok(stone.generals.length >= 3, '灵石应包含坊市、强化、宗门等通用用途')
  assert.equal(stone.totalCount, stone.generals.length)

  const awaken = resolveItemUsages('item.awakening-stone')
  assert.equal(awaken.generals.length, 1)
  assert.ok(awaken.generals[0].title.includes('特质'))

  const zhuji = resolveItemUsages('item.zhuji-pill')
  assert.equal(zhuji.generals.length, 2)
  assert.ok(zhuji.generals.some(g => g.title.includes('底蕴')), '筑基丹应包含直接服用获得底蕴说明')
  assert.ok(zhuji.generals.some(g => g.title.includes('根基')), '筑基丹应包含凝练根基降费说明')

  const mingshi = resolveItemUsages('item.mingshi')
  assert.equal(mingshi.generals.length, 2)
  assert.ok(mingshi.generals.some(g => g.title.includes('刻印')), '命石应包含刻印传送点用途说明')
  assert.ok(mingshi.generals.some(g => g.title.includes('传送')), '命石应包含瞬息传送用途说明')

  const reverseFate = resolveItemUsages('item.reverse-fate-pill')
  assert.equal(reverseFate.generals.length, 1)
  assert.ok(reverseFate.generals[0].title.includes('逆天改命'))

  const lingpai = resolveItemUsages('item.zongmen-lingpai')
  assert.equal(lingpai.generals.length, 1)
  assert.ok(lingpai.generals[0].title.includes('开宗立派'))

  setMockState({
    actions: [],
    buildings: [],
    equipment: [],
    items: [
      { itemId: 'item.alchemy-flame', name: '地火引', kind: 'consumable', category: 'consumable', alchemyMultiplier: 1.25 },
    ],
    encounters: [],
  })
  const flame = resolveItemUsages('item.alchemy-flame')
  assert.equal(flame.generals.length, 1, '炼丹倍率消耗品（地火引）应识别出生活技艺增益用途')

  const unknown = resolveItemUsages('item.nonexistent-id')
  assert.equal(unknown.totalCount, 0)
})

test('resolveItemUsages: 可分解材料（disassembleOutputs）反推分解产出蕴灵石', () => {
  setMockState({
    actions: [],
    buildings: [],
    equipment: [],
    items: [
      { itemId: 'item.yunling-stone', name: '蕴灵石', kind: 'material', category: 'material', tier: 3, level: 12 },
      {
        itemId: 'item.qingyun-secret-crystal',
        name: '青云秘晶',
        kind: 'material',
        category: 'material',
        tier: 3,
        level: 12,
        disassembleOutputs: { 'item.yunling-stone': 1 },
      },
      {
        itemId: 'item.demon-dan',
        name: '妖丹',
        kind: 'material',
        category: 'material',
        tier: 2,
        level: 12,
        disassembleOutputs: { 'item.yunling-stone': 2 },
      },
    ],
    encounters: [],
  })

  const crystalUsages = resolveItemUsages('item.qingyun-secret-crystal')
  assert.equal(crystalUsages.disassembleMaterials.length, 1)
  assert.equal(crystalUsages.disassembleMaterials[0].itemId, 'item.yunling-stone')
  assert.equal(crystalUsages.disassembleMaterials[0].recipeAmount, 1)

  const danUsages = resolveItemUsages('item.demon-dan')
  assert.equal(danUsages.disassembleMaterials.length, 1)
  assert.equal(danUsages.disassembleMaterials[0].itemId, 'item.yunling-stone')
  assert.equal(danUsages.disassembleMaterials[0].recipeAmount, 2)
})

test('通用残卷只展示自选研读，专属书卷保留自身用途与分解产量', () => {
  const universal = 'item.universal-fragment'
  setMockState({
    actions: [], buildings: [], equipment: [], encounters: [],
    items: [
      { itemId: universal, name: '通用残卷', kind: 'consumable', category: 'manual', subCategory: 'manualFragment' },
      { itemId: 'item.tome.heavy-slash', name: '重斩秘籍', disassembleOutputs: { [universal]: 20 } },
      { itemId: 'item.fragment.heavy-slash', name: '重斩残卷', disassembleOutputs: { [universal]: 1 } },
    ],
  })
  const use = resolveItemUsages(universal)
  assert.deepEqual(use.disassembleMaterials, [])
  assert.equal(use.generals.length, 1)
  assert.match(use.generals[0].desc, /500/)
  const tome = resolveItemUsages('item.tome.heavy-slash')
  const fragment = resolveItemUsages('item.fragment.heavy-slash')
  assert.equal(tome.disassembleMaterials[0].recipeAmount, 20)
  assert.equal(fragment.disassembleMaterials[0].recipeAmount, 1)
  assert.equal(fragment.generals.length, 2)
})
