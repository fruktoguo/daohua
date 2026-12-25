import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { readdirSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'

// 编译 ids.ts 获得纯净 ESM 模块（mock 掉对 React/Zustand 的 i18n 目录依赖）
const tempOut = path.join(tmpdir(), `daohua-catalog-item-level-${Date.now()}.mjs`)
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
          contents: 'export const getT = () => (key) => key; export const useT = () => (key) => key; export const hasTranslation = () => false;',
          loader: 'js',
        }))
      },
    },
  ],
})
const {
  EQUIPMENT_BASE_SELL_PRICES,
  getItemReferencePrice,
  isActionUnlocked,
  resolveCatalogItemLevel,
  resolveCatalogItemMetadata,
  resolveEquipmentBaseSellPrice,
  resolveItemMetadata,
  resolveActionLevel,
} = await import(pathToFileURL(tempOut).href)

test('代表等级解析与服务端 ResolveItemLevel 同口径：直读显式 level，缺省按 1 级', () => {
  assert.equal(resolveCatalogItemLevel({ level: 9 }, undefined), 9)
  // tier=1 的 level=3 物品必须直读显式 3 级，不得按等阶折算为 1 级
  assert.equal(resolveCatalogItemLevel(undefined, { level: 3 }), 3)
  assert.equal(resolveCatalogItemLevel(undefined, { level: 1 }), 1)
  // 未声明显式等级时统一回退 1 级，不再按 tier 推算 18/30
  assert.equal(resolveCatalogItemLevel(undefined, { level: null }), 1)
  assert.equal(resolveCatalogItemLevel({ tier: 2 }, undefined), 1)
  assert.equal(resolveCatalogItemLevel(null, null), 1)
})

test('目录元数据解析优先装备与物品真实等级，避免被等阶折算覆盖为 1/18/30', () => {
  const xuantie = resolveCatalogItemMetadata('equipment.xuantie-sword', {
    equipmentDefinition: {
      equipmentId: 'equipment.xuantie-sword',
      name: '玄铁长剑',
      slot: 'weapon',
      tier: 1,
      level: 9,
    },
    tier: 1,
  })
  assert.equal(xuantie.level, 9)
  assert.equal(xuantie.tier, 1)
  assert.equal(xuantie.rarity, 'mundane')

  const duanchen = resolveCatalogItemMetadata('equipment.duanchen-blade', {
    equipmentDefinition: {
      equipmentId: 'equipment.duanchen-blade',
      name: '断尘刀',
      slot: 'weapon',
      tier: 3,
      level: 20,
    },
    tier: 3,
  })
  assert.equal(duanchen.level, 20)
  assert.equal(duanchen.tier, 3)
  assert.equal(duanchen.rarity, 'mystic')

  // 未在静态注册表登记的新装备：仍须从服务端 equipmentDefinition 读取真实 tier 与 level
  const customEq = resolveCatalogItemMetadata('equipment.future-blade', {
    equipmentDefinition: {
      equipmentId: 'equipment.future-blade',
      name: '太虚神锋',
      slot: 'weapon',
      tier: 3,
      level: 24,
    },
    tier: 1,
  })
  assert.equal(customEq.level, 24)
  assert.equal(customEq.tier, 3)
  assert.equal(customEq.rarity, 'mystic')

  // 显式等级的消耗品/材料也保留真实 level
  const mat = resolveCatalogItemMetadata('item.demon-dan', {
    itemDefinition: {
      itemId: 'item.demon-dan',
      name: '妖丹',
      description: '',
      kind: 'material',
      category: 'material',
      tier: 2,
      level: 12,
      sellPrice: 10,
      isTradable: true,
      usableBars: [],
      cooldownSeconds: 0,
      hitpointRestore: 0,
      manapointRestore: 0,
      buffEffects: null,
      durationSeconds: 0,
      isContinuous: false,
      cultivationMultiplier: 1,
      gatheringMultiplier: 1,
      alchemyMultiplier: 1,
    },
  })
  assert.equal(mat.level, 12)
  assert.equal(mat.tier, 2)
  assert.equal(mat.rarity, 'yellow')

  // 离线静态元数据：9 级装备不应回退为 1 级
  assert.equal(resolveItemMetadata('equipment.xuantie-sword')?.level, 9)
  assert.equal(resolveItemMetadata('equipment.bibo-pendant')?.level, 9)

  // 行动等级兜底：缺省 action.level 时优先读取产出装备的真实等级
  const forgeLevel = resolveActionLevel(
    {
      id: 'forge.xuantie-sword',
      name: '锻造玄铁长剑',
      description: '',
      type: 'alchemy',
      durationSeconds: 10,
      yields: [{ kind: 'item', id: 'equipment.xuantie-sword', amount: 1 }],
    },
    [],
    [{ equipmentId: 'equipment.xuantie-sword', tier: 1, level: 9 }],
    [],
  )
  assert.equal(forgeLevel, 9)
})

test('讨伐行动不受境界等级门禁锁定，level 仅作推荐强度参考；制造/探索与底蕴配方仍受对应门槛限制', () => {
  const crusade18 = {
    id: 'combat.sweep-twilight-valley',
    name: '讨伐 星陨异境',
    description: '',
    type: 'combat',
    executionKind: 'combat-encounter',
    level: 18,
    durationSeconds: 0,
  }
  const crusade24 = {
    id: 'combat.sweep-wumeng-marsh',
    name: '讨伐 雾梦泽',
    description: '',
    type: 'combat',
    executionKind: 'combat-encounter',
    level: 24,
    durationSeconds: 0,
  }
  assert.equal(resolveActionLevel(crusade18), 18)
  assert.equal(resolveActionLevel(crusade24), 24)
  assert.equal(isActionUnlocked(crusade18, 18, 1, 0), true)
  assert.equal(isActionUnlocked(crusade24, 24, 1, 0), true)

  const gather18 = {
    id: 'explore.mine-crimson-copper',
    name: '开采赤铜矿',
    description: '',
    type: 'exploration',
    technique: 'mining',
    level: 18,
    durationSeconds: 10,
  }
  assert.equal(isActionUnlocked(gather18, 18, 1, 0), false)
  assert.equal(isActionUnlocked(gather18, 18, 18, 0), true)
  assert.equal(isActionUnlocked(gather18, 18, 1, 18), true)

  const reversePill = {
    id: 'alchemy.refine-reverse-fate-pill',
    name: '逆命丹',
    description: '',
    type: 'alchemy',
    technique: 'alchemy',
    level: 18,
    foundationCostRatio: 0.5,
    durationSeconds: 10,
  }
  assert.equal(isActionUnlocked(reversePill, 18, 17, 30), false)
  assert.equal(isActionUnlocked(reversePill, 18, 18, 0), true)
})

test('EQUIPMENT_BASE_SELL_PRICES 100% 覆盖全仓 181 件装备且与后端双倍原材料公式严格一致', () => {
  const root = process.cwd()
  const loadDir = rel => {
    const dir = path.resolve(root, rel)
    const out = []
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue
      const parsed = JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
      if (Array.isArray(parsed)) out.push(...parsed)
    }
    return out
  }

  const equipments = loadDir('config/game-data/equipment')
  const items = new Map(loadDir('config/game-data/items').map(i => [i.id, i]))
  const forgingActions = JSON.parse(readFileSync(path.resolve(root, 'config/game-data/actions/forging.json'), 'utf8'))

  const costMemo = new Map()
  const computeCost = (eqId, depth = 0) => {
    assert.ok(depth <= 4, `配方递归超限: ${eqId}`)
    if (costMemo.has(eqId)) return costMemo.get(eqId)
    const recipe = forgingActions.find(
      a => a.technique === 'forging' && Array.isArray(a.yields) && a.yields.some(y => y.kind === 'item' && y.id === eqId && y.amount > 0),
    )
    assert.ok(recipe, `缺少锻造配方: ${eqId}`)
    const outAmt = recipe.yields
      .filter(y => y.kind === 'item' && y.id === eqId)
      .reduce((s, y) => s + y.amount, 0)
    let cost = 0
    for (const [inId, qty] of Object.entries(recipe.inputs ?? {})) {
      if (inId.startsWith('equipment.')) {
        cost += computeCost(inId, depth + 1) * qty
      } else {
        const mat = items.get(inId)
        assert.ok(mat && mat.sellPrice > 0, `原料缺失或无售价: ${inId} (for ${eqId})`)
        cost += mat.sellPrice * qty
      }
    }
    const unitCost = cost / outAmt
    costMemo.set(eqId, unitCost)
    return unitCost
  }

  assert.equal(equipments.length, 181)
  assert.equal(Object.keys(EQUIPMENT_BASE_SELL_PRICES).length, equipments.length)
  for (const eq of equipments) {
    const expectedBase = computeCost(eq.id) * 2
    assert.equal(
      EQUIPMENT_BASE_SELL_PRICES[eq.id],
      expectedBase,
      `装备基础回收价不匹配: ${eq.id}`,
    )
    assert.equal(resolveEquipmentBaseSellPrice(eq.id), expectedBase)
  }

  // 无成交记录时 getItemReferencePrice 对雾梦泽/龙珠等装备回退准确回收价，且支持 equipmentCatalog 护件口径
  assert.equal(getItemReferencePrice('equipment.dragon-pearl-pendant', 0, [], null), 145440)
  assert.equal(getItemReferencePrice('equipment.jiying-sword', 0, [], null), 8208)
  const customEqCatalog = [
    {
      equipmentId: 'equipment.custom-probe',
      name: '试炼器',
      slot: 'weapon',
      sellPrice: 1000,
      enhanceProtectionItems: ['item.probe-guard'],
    },
  ]
  const customItems = [{ itemId: 'item.probe-guard', name: '护器石', sellPrice: 200 }]
  assert.equal(getItemReferencePrice('equipment.custom-probe', 0, customItems, null, customEqCatalog), 1000)
})

test('ITEM_META_CORES 覆盖全仓所有配表道具（含 Lv.42 天阶古籍与残卷）且代表等级零回退', () => {
  const root = process.cwd()
  const itemsDir = path.resolve(root, 'config/game-data/items')
  const allItems = []
  for (const file of readdirSync(itemsDir)) {
    if (!file.endsWith('.json')) continue
    const parsed = JSON.parse(readFileSync(path.join(itemsDir, file), 'utf8'))
    if (Array.isArray(parsed)) allItems.push(...parsed)
  }
  assert.ok(allItems.length > 0)
  for (const raw of allItems) {
    const staticMeta = resolveItemMetadata(raw.id)
    assert.ok(staticMeta, `道具未在静态 ITEM_META_CORES 登记: ${raw.id}`)
    const expectedLevel = typeof raw.level === 'number' ? raw.level : 1
    assert.equal(staticMeta.level, expectedLevel, `静态道具等级不匹配: ${raw.id}`)
    const catalogMeta = resolveCatalogItemMetadata(raw.id, {
      itemDefinition: {
        itemId: raw.id,
        name: raw.name,
        description: raw.description ?? '',
        kind: raw.kind ?? 'material',
        category: raw.category ?? 'material',
        tier: raw.tier ?? 1,
        level: expectedLevel,
        sellPrice: raw.sellPrice ?? 0,
        isTradable: Boolean(raw.isTradable),
        usableBars: [],
        cooldownSeconds: 0,
        hitpointRestore: 0,
        manapointRestore: 0,
        buffEffects: null,
        durationSeconds: 0,
        isContinuous: false,
        cultivationMultiplier: 1,
        gatheringMultiplier: 1,
        alchemyMultiplier: 1,
      },
    })
    assert.equal(catalogMeta.level, expectedLevel, `目录元数据等级不匹配: ${raw.id}`)
  }
})

await rm(tempOut, { force: true })
