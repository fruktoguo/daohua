import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// 材料品阶体系不变量（总纲 §6.7 / §4.6.3）：凡品=采集直出与高爆率战利品，稀有=低概率掉落，
// 稀有度随产出源（怪物等阶）逐阶抬升；常规物品与装备制造只允许消耗凡品材料。
// 这些断言保护的是「配表改一个 tier 就静默破坏制造经济与关卡」这一类回归：
// 单看某一条材料配置无法发现，必须跨 items / monsters / actions 三域联合校验。

const DATA_ROOT = path.resolve(process.cwd(), 'config/game-data')
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(DATA_ROOT, rel), 'utf8'))
const readDir = (rel) => fs.readdirSync(path.join(DATA_ROOT, rel)).filter(f => f.endsWith('.json'))

const materials = readJson('items/materials.json')
const materialById = new Map(materials.map(it => [it.id, it]))
const monsters = readDir('monsters').flatMap(f => readJson(`monsters/${f}`))
const actions = readDir('actions').flatMap(f => readJson(`actions/${f}`))

/** 与前端 convertLevelToTier 同口径（1 级→T1，18 级→T2，每 12 级一阶） */
const levelToTier = (level) => (level <= 1 ? 1 : Math.min(8, Math.floor((level - 18) / 12) + 2))

/** 非材料的秘籍/残卷按独立爆率体系投放，不参与材料品阶规则 */
const isGradeMaterial = (itemId) =>
  materialById.has(itemId) && materialById.get(itemId).category === 'material'

const rareEquipmentIds = new Set([
  'equipment.baihu-dagger',
  'equipment.rongling-pendant',
  'equipment.handi-armor',
  'equipment.duanchen-blade',
  'equipment.mingsha-crown',
  'equipment.fentian-greaves',
  'equipment.demon-core-staff',
  'equipment.changhu-pendant',
  'equipment.golden-ape-cloak',
  'equipment.starfall-crown',
  'equipment.wuyin-spirit-sword',
  'equipment.cangwu-tianshu-staff',
  'equipment.black-croc-shield',
  'equipment.guiche-crimson-fan',
  'equipment.dragon-pearl-pendant',
  'equipment.jindan-39', 'equipment.jindan-40', 'equipment.jindan-41',
  'equipment.jindan-42', 'equipment.jindan-43', 'equipment.jindan-44',
])

/** 顶级功能丹药与高阶奇阵允许消耗蕴灵石（总纲 §6.7 / §20.3：高阶消耗品以蕴灵石作为珍稀催化剂）。 */
const yunlingStoneAllowlist = new Set([
  'item.taiqing-huajie-pill',
  'item.xueji-formation-disk',
])

const fabaoRecipes = actions.filter(a => a.id.startsWith('forge.fabao-'))
test('法宝炼器：八件天品成品由副本主材与蕴灵石炼成', () => {
  const products = new Set()
  for (const recipe of fabaoRecipes) {
    const product = recipe.id.replace('forge.', 'item.')
    assert.equal(recipe.technique, 'forging')
    assert.equal(materialById.get(product)?.tier, 5)
    assert.deepEqual(recipe.yields.filter(y => y.kind === 'item').map(y => y.id), [product])
    assert.ok(recipe.inputs['item.yunling-stone'] > 0)
    assert.ok(Object.keys(recipe.inputs).some(id => id !== 'item.yunling-stone' && materialById.get(id)?.tier > 1))
    products.add(product)
  }
  assert.equal(products.size, 8)
  assert.deepEqual(products, new Set(materials.filter(m => m.id.startsWith('item.fabao-')).map(m => m.id)))
})

const gatherYields = new Set()
const manufacturingInputs = new Set()
const rareEquipmentInputs = new Map()
for (const action of actions) {
  if (fabaoRecipes.includes(action)) continue
  const yields = action.yields ?? []
  for (const y of yields) {
    if (y.kind === 'item' && y.id && isGradeMaterial(y.id)) gatherYields.add(y.id)
  }
  // 制造 = 生活制造大类的 alchemy/forging/talisman/formation 行动
  if (action.type === 'alchemy' || action.type === 'enhancement') {
    const rareItem = yields.find(y => rareEquipmentIds.has(y.id))
    const allowsYunlingStone = yields.some(y => yunlingStoneAllowlist.has(y.id))
    if (rareItem) {
      rareEquipmentInputs.set(rareItem.id, Object.keys(action.inputs ?? {}))
    } else {
      for (const itemId of Object.keys(action.inputs ?? {})) {
        if (allowsYunlingStone && itemId === 'item.yunling-stone') continue
        manufacturingInputs.add(itemId)
      }
    }
  }
}

/** itemId → 掉落源列表（含怪物等阶） */
const dropSources = new Map()
for (const monster of monsters) {
  for (const drop of monster.dropTable ?? []) {
    if (!isGradeMaterial(drop.itemId)) continue
    const list = dropSources.get(drop.itemId) ?? []
    list.push({ monsterId: monster.id, level: monster.level ?? 1, chance: drop.dropChance ?? 1 })
    dropSources.set(drop.itemId, list)
  }
}

test('材料品阶：所有材料必须显式声明 tier（禁止靠缺省值兜底）', () => {
  const missing = materials.filter(it => it.category === 'material' && !Number.isInteger(it.tier))
  assert.deepEqual(missing.map(it => it.id), [], '每项材料的 tier 必须显式写进配表')
})

test('材料品阶：采集直出与高爆率战利品（≥50%）一律凡品 tier1', () => {
  const violations = []
  for (const itemId of gatherYields) {
    const tier = materialById.get(itemId)?.tier
    if (tier !== 1) violations.push(`${itemId} 采集直出却是 tier${tier}`)
  }
  for (const [itemId, sources] of dropSources) {
    if (!sources.some(s => s.chance >= 0.5)) continue
    const tier = materialById.get(itemId)?.tier
    if (tier !== 1) violations.push(`${itemId} 高爆率掉落却是 tier${tier}`)
  }
  assert.deepEqual(violations, [], '采集直出与高爆率战利品必须全部为凡品')
})

test('材料品阶：低概率掉落（<50%）一律稀有，且稀有度 = 产出源等阶 + 1', () => {
  const violations = []
  for (const [itemId, sources] of dropSources) {
    const rare = sources.filter(s => s.chance < 0.5)
    const tier = materialById.get(itemId)?.tier
    if (rare.length === 0) continue
    if (tier < 2) {
      violations.push(`${itemId} 低概率掉落却是 tier${tier}`)
      continue
    }
    const expected = Math.max(...rare.map(s => levelToTier(s.level) + 1))
    if (tier !== expected) {
      violations.push(`${itemId} 稀有 tier${tier} ≠ 产出源等阶+1（应为 tier${expected}）`)
    }
  }
  assert.deepEqual(violations, [])
})

test('材料品阶：常规物品与装备制造只允许消耗凡品材料', () => {
  const violations = []
  for (const itemId of manufacturingInputs) {
    const tier = materialById.get(itemId)?.tier
    // 非材料条目（装备、残卷等）不在材料品阶规则内
    if (tier === undefined) continue
    if (tier !== 1) violations.push(`${itemId} 为 tier${tier} 稀有材料却被常规制造配方消耗`)
  }
  assert.deepEqual(violations, [], '稀有材料不得出现在常规制造配方的消耗栏')
})

test('材料品阶：专属特殊装备锻造必须消耗对应稀有材料', () => {
  assert.equal(rareEquipmentInputs.size, rareEquipmentIds.size, '全部专属特殊装备必须拥有锻造配方')
  for (const [equipId, inputs] of rareEquipmentInputs) {
    const rareInputs = inputs.filter(id => (materialById.get(id)?.tier ?? 1) >= 2)
    assert.equal(rareInputs.length, 1, `${equipId} 锻造配方必须且只能消耗 1 种稀有材料`)
  }
})

const jindanSets = [[1, 2, 3, 4], [5, 6, 7, 21, 9], [22, 23, 24, 25], [10, 11, 12, 16, 13], [27, 28, 32, 29], [33, 34, 8, 38]]
const jindanNumbers = [...jindanSets.flat(), 39, 40, 41, 42, 43, 44]

test('金丹：32 张配方都有新料，四珍与追忆的锻材、代护、来源一致', () => {
  const special = ['jinggu-yu', 'jiaolei-zhu', 'wuying-wei', 'jiri-zhusha', 'daohaizhutai', 'buxidengxin']
  const dungeons = readJson('dungeons/dungeons.json')
  const equipment = readDir('equipment').flatMap(f => readJson(`equipment/${f}`))
  assert.equal(actions.filter(a => a.id.startsWith('forge.jindan-')).length, 32)
  for (const i of jindanNumbers) {
    const id = `equipment.jindan-${String(i).padStart(2, '0')}`
    const recipes = actions.filter(a => a.technique === 'forging' && a.yields?.some(y => y.id === id && y.amount === 1))
    assert.equal(recipes.length, 1, id)
    assert.equal(recipes[0].level, 42, id)
    const inputs = Object.keys(recipes[0].inputs)
    assert.ok(inputs.some(key => {
      const mat = materialById.get(key)
      return mat?.category === 'material' && mat.level >= 43 && mat.level <= 54 && mat.tier === 1
    }), `${id} 缺少金丹两图常规材料`)
    if (i <= 38) continue
    const key = `item.${special[i - 39]}`
    assert.ok(recipes[0].inputs[key] > 0, id)
    assert.deepEqual(equipment.find(e => e.id === id).enhanceProtectionItems, [key], id)
    if (i <= 42) assert.ok(dropSources.get(key)?.some(s => s.chance > 0), key)
    else {
      const dungeonId = i === 43 ? 'dungeon.xuanhai-yingong' : 'dungeon.buye-wangting'
      const loot = dungeons.find(d => d.id === dungeonId).clearLootTable
      assert.ok(loot.some(e => e.itemId === key && e.dropChance > 0 && !e.minDifficulty), key)
    }
  }
})

test('金丹升阶：专属与通用互斥，逐件核对白板，升阶不降低任一顺位和特殊点数', () => {
  // 按装备编号核对定稿白板，分散型与专精型不再共用部位定额。
  const budgets = {
    1: 160.5, 2: 186, 3: 96.5, 4: 89, 5: 146, 6: 168.5, 7: 90, 8: 96,
    9: 93, 10: 183.5, 11: 194, 12: 95.5, 13: 92.5, 16: 103, 21: 90, 22: 175,
    23: 176, 24: 91.5, 25: 98, 27: 120, 28: 149, 29: 85, 32: 87, 33: 193.5,
    34: 176, 38: 96.5, 39: 111, 40: 103, 41: 117.5, 42: 112, 43: 132, 44: 128,
  }
  const atRank = (e, index) => index < Math.max(e.rankedFlatStats.length, e.rankedBaseStatRatios.length)
    ? [e.rankedFlatStats[index] ?? 0, e.rankedBaseStatRatios[index] ?? 0]
    : [e.universalFlatStat ?? 0, e.universalBaseStatRatio ?? 0]
  const byId = new Map(readDir('equipment').flatMap(f => readJson(`equipment/${f}`)).map(e => [e.id, e]))
  const gear = [...byId.values()].filter(e => e.id.startsWith('equipment.jindan-'))
  assert.equal(gear.length, 32)
  const damageGear = gear.filter(e => /^(逐浪|断潮|回风|天机)/.test(e.name))
  for (const tank of gear.filter(e => /^(负岳|鲸脊)/.test(e.name))) {
    const peers = damageGear.filter(e => e.slot === tank.slot)
    assert.ok(peers.length, tank.name)
    for (const peer of peers) {
      assert.ok(atRank(tank, 0).every((v, i) => v < atRank(peer, 0)[i]), tank.name + peer.name)
    }
  }
  for (const e of byId.values()) {
    if (!e.id.startsWith('equipment.jindan-')) {
      assert.equal(e.rankedFlatStats, undefined, e.id)
      assert.equal(e.rankedBaseStatRatios, undefined, e.id)
      assert.equal(e.universalFlatStat, undefined, e.id)
      assert.equal(e.universalBaseStatRatio, undefined, e.id)
    }
  }
  for (const e of gear) {
    const recipe = actions.find(a => a.yields?.some(y => y.id === e.id))
    const inputs = Object.keys(recipe.inputs).filter(id => id.startsWith('equipment.'))
    assert.equal(inputs.length, 1, e.id)
    const [baseId] = inputs
    const base = byId.get(baseId)
    assert.equal(e.slot, base.slot, e.name)
    assert.equal(e.level, 43)
    assert.equal(e.quality, Number(e.id.slice(-2)) <= 38 ? 4 : Number(e.id.slice(-2)) <= 42 ? 5 : 6)
    assert.equal(base.quality, e.quality === 4 ? 3 : 4)
    if (base.quality === 3) {
      // 同槽锻造原型的进攻与护甲分别按第一顺位复核。筑基具名护甲在加载时两列翻倍。
      const [flat, ratio] = atRank(e, 0)
      for (const key of ['physicalAttack', 'spellAttack', 'physicalArmor']) {
        const defense = key === 'physicalArmor' ? 2 : 1
        const weight = key === 'physicalAttack' ? 1 : 2
        const baseFlat = (base.flatStats[key] ?? 0) * defense
        const baseRatio = (base.baseStatRatios[key] ?? 0) * defense
        assert.ok(flat * weight * defense >= 1.3 * baseFlat, e.name + key)
        assert.ok(ratio * defense >= 1.3 * baseRatio, e.name + key)
      }
    }
    assert.equal(e.baseStatRatios, undefined, e.id)
    assert.equal(e.flatStats.physicalDamageBonusPoints, e.flatStats.spellDamageBonusPoints, e.id)
    assert.equal(e.flatStats.talismanDamageBonusPoints, e.flatStats.formationDamageBonusPoints, e.id)
    for (const [key, value] of Object.entries(base.flatStats)) {
      if (key.endsWith('Points')) assert.ok(e.flatStats[key] >= value, `${e.name}：${key}`)
    }
    for (const part of ['rankedFlatStats', 'rankedBaseStatRatios']) {
      assert.ok(e[part].length > 0 && e[part].length <= 12, e.name)
      assert.ok(e[part].every(v => Number.isFinite(v) && v >= 0), e.name)
    }
    for (const key of ['universalFlatStat', 'universalBaseStatRatio']) {
      if (key in e) assert.ok(Number.isFinite(e[key]) && e[key] > 0, e.name)
    }
    const regen = Object.entries(e.flatStats).reduce((sum, [k, v]) => {
      assert.ok(k.endsWith('Points') || k === 'hitpointRegen' || k === 'manapointRegen', e.name)
      return sum + (k.endsWith('Regen') ? 4 * v : 0)
    }, 0)
    let budget = regen
    for (let i = 0; i < 12; i++) {
      const [flat, ratio] = atRank(e, i)
      assert.ok(flat > 0 || ratio > 0, `${e.name} 第 ${i + 1} 顺位无收益`)
      budget += flat + ratio * 100
      if (base.quality === 4) {
        const [baseFlat, baseRatio] = atRank(base, i)
        assert.ok(flat >= baseFlat && ratio >= baseRatio, `${e.name} 第 ${i + 1} 顺位低于原型`)
      }
    }
    const expected = budgets[Number(e.id.slice(-2))]
    assert.ok(Math.abs(budget - expected) < 1e-6, `${e.name} 白板 ${budget} 应为 ${expected}`)
  }
})

test('材料品阶：凡品材料必有正产出来源（采集 / 高爆率掉落 / 凡品加工）', () => {
  const refinedByTier1Only = new Set()
  for (const action of actions) {
  if (fabaoRecipes.includes(action)) continue
    if (action.type !== 'alchemy') continue
    const inputs = Object.keys(action.inputs ?? {})
    if (!inputs.every(id => (materialById.get(id)?.tier ?? 1) === 1)) continue
    for (const y of action.yields ?? []) {
      if (y.kind === 'item' && y.id && isGradeMaterial(y.id)) refinedByTier1Only.add(y.id)
    }
  }
  const orphans = materials
    .filter(it => it.category === 'material' && it.tier === 1)
    .map(it => it.id)
    .filter(id =>
      !gatherYields.has(id)
      && !refinedByTier1Only.has(id)
      && !(dropSources.get(id) ?? []).some(s => s.chance >= 0.5))
  assert.deepEqual(orphans, [], '凡品材料必须能从采集、高爆率掉落或凡品加工中获得')
})

test('材料等级：所有材料必须显式声明 level，且等级对齐产出源生态（怪物等级或采集行动等级）', () => {
  const missingLevel = materials.filter(it => it.category === 'material' && (!Number.isInteger(it.level) || it.level < 1))
  assert.deepEqual(missingLevel.map(it => it.id), [], '每项材料的 level 必须显式声明且 >= 1')

  const violations = []
  for (const it of materials) {
    if (it.category !== 'material') continue
    const sources = dropSources.get(it.id)
    if (sources && sources.length > 0) {
      const minMonsterLvl = Math.min(...sources.map(s => s.level))
      const maxMonsterLvl = Math.max(...sources.map(s => s.level))
      // 材料等级应落在产出怪物的等级跨度内（允许上下浮动 2 级以保证阶梯平滑）
      if (it.level < minMonsterLvl - 2 || it.level > maxMonsterLvl + 2) {
        violations.push(`${it.id}(Lv.${it.level}) 与产出怪物等级区间 [${minMonsterLvl}, ${maxMonsterLvl}] 偏离过大`)
      }
    }
  }
  assert.deepEqual(violations, [], '怪物掉落材料等级必须与产出怪物等级区间对齐')
})
