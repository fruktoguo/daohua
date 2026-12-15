import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

// esbuild 动态 bundle itemSources.tsx 纯逻辑解析函数
const tempOut = path.join(tmpdir(), `daohua-item-sources-test-${Date.now()}.mjs`)

await build({
  entryPoints: [path.resolve(process.cwd(), 'frontend/src/game/itemSources.tsx')],
  bundle: true,
  format: 'esm',
  outfile: tempOut,
  logLevel: 'error',
  jsx: 'automatic',
  define: {
    'import.meta.env': '{}',
  },
  plugins: [
    {
      name: 'mock-i18n-and-store',
      setup(b) {
        b.onResolve({ filter: /i18n$/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
        b.onResolve({ filter: /gameStore$/ }, args => ({ path: args.path, namespace: 'mock-store' }))
        b.onResolve({ filter: /FloatingPopover$/ }, args => ({ path: args.path, namespace: 'mock-popover' }))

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
            globalThis.__mockState = {
              encounters: [],
              actions: [],
              items: [],
            };
            export const useGameStore = {
              getState: () => globalThis.__mockState,
              setState: (next) => { globalThis.__mockState = { ...globalThis.__mockState, ...next }; },
            };
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-popover' }, () => ({
          contents: `
            export const FloatingPopover = () => null;
          `,
          loader: 'js',
        }))
      },
    },
  ],
})

const { resolveItemSources, resolveItemSourcesAsideCard } = await import(pathToFileURL(tempOut).href)
const setMockState = (next) => { globalThis.__mockState = { ...globalThis.__mockState, ...next } }

test('resolveItemSources: 妖兽掉落能正确反查，并按等阶与掉率排序', () => {
  setMockState({
    encounters: [
      {
        encounterId: 'enc.wolf-pack',
        name: '青云古道·狼群',
        enemy: {
          enemyId: 'monster.green-wolf',
          name: '青煞狼',
          tier: 1,
          level: 3,
          rank: 'normal',
          drops: [
            { itemId: 'item.beast-bone', dropChance: 0.5, minQuantity: 1, maxQuantity: 2 },
          ],
        },
        randomSpawns: [],
        eliteEnemies: [
          {
            enemyId: 'monster.wolf-king',
            name: '青煞狼王',
            tier: 2,
            level: 10,
            rank: 'boss',
            drops: [
              { itemId: 'item.beast-bone', dropChance: 1.0, minQuantity: 5, maxQuantity: 5 },
            ],
          },
        ],
        bossEnemies: [],
      },
    ],
    actions: [],
    items: [],
  })

  const result = resolveItemSources('item.beast-bone')
  assert.equal(result.totalMonstersCount, 2, '应包含2只掉落怪物')
  assert.equal(result.monsters.length, 2)
  // T2 狼王应排在 T1 普通狼前面
  assert.equal(result.monsters[0].enemyId, 'monster.wolf-king')
  assert.equal(result.monsters[0].dropChance, 1.0)
  assert.equal(result.monsters[1].enemyId, 'monster.green-wolf')
  assert.equal(result.monsters[1].dropChance, 0.5)
})

test('resolveItemSources: 怪物超过 5 只时自动截断并保留总数统计', () => {
  const spawns = []
  for (let i = 1; i <= 8; i++) {
    spawns.push({
      enemy: {
        enemyId: `monster.beast-${i}`,
        name: `山兽${i}号`,
        tier: 1,
        level: i,
        drops: [{ itemId: 'item.beast-hide', dropChance: 0.2, minQuantity: 1, maxQuantity: 1 }],
      },
      weight: 1,
      strength: 1,
    })
  }

  setMockState({
    encounters: [
      {
        encounterId: 'enc.zoo',
        name: '万兽林',
        enemy: {
          enemyId: 'monster.alpha',
          name: '头兽',
          tier: 1,
          level: 1,
          drops: [],
        },
        randomSpawns: spawns,
        eliteEnemies: [],
        bossEnemies: [],
      },
    ],
    actions: [],
    items: [],
  })

  const result = resolveItemSources('item.beast-hide')
  assert.equal(result.totalMonstersCount, 8, '总数应为8只')
  assert.equal(result.monsters.length, 5, '展示列表应截断为前5只')

  const fullResult = resolveItemSources('item.beast-hide', { unlimited: true })
  assert.equal(fullResult.totalMonstersCount, 8, '无截断模式总数保持8只')
  assert.equal(fullResult.monsters.length, 8, '无截断模式应完整返回全部8只怪物')
})

test('resolveItemSources: 制造配方与生活技艺产出正确归类反查', () => {
  setMockState({
    encounters: [],
    actions: [
      {
        id: 'forge.qingfeng-sword',
        name: '锻造 青锋剑',
        type: 'alchemy',
        technique: 'forging',
        durationSeconds: 15,
        yields: [
          { kind: 'item', id: 'equipment.qingfeng-sword', amount: 1, per: 'repeat' },
        ],
      },
      {
        id: 'explore.gather-herb',
        name: '采摘 凝气草',
        type: 'exploration',
        technique: 'gathering',
        level: 1,
        durationSeconds: 8,
        yields: [
          { kind: 'item', id: 'item.ningxue-grass', amount: 1, per: 'repeat' },
        ],
      },
    ],
    items: [],
    equipment: [
      { equipmentId: 'equipment.qingfeng-sword', name: '青锋剑', slot: 'weapon', level: 12, tier: 2 },
    ],
  })

  const swordSources = resolveItemSources('equipment.qingfeng-sword')
  assert.equal(swordSources.crafting.length, 1)
  assert.equal(swordSources.crafting[0].actionId, 'forge.qingfeng-sword')
  assert.equal(swordSources.crafting[0].category, 'crafting')
  assert.equal(swordSources.crafting[0].level, 12, '省略显式 action.level 的锻造配方应自动从产物等级推导需求等级')
  assert.equal(swordSources.gatherings.length, 0)

  const herbSources = resolveItemSources('item.ningxue-grass')
  assert.equal(herbSources.gatherings.length, 1)
  assert.equal(herbSources.gatherings[0].actionId, 'explore.gather-herb')
  assert.equal(herbSources.gatherings[0].category, 'gathering')
  assert.equal(herbSources.crafting.length, 0)
})

test('resolveItemSources: 通用货币（灵石、功德）特殊概括处理，不罗列全图怪兽', () => {
  setMockState({
    encounters: [
      {
        encounterId: 'enc.common',
        name: '全图怪',
        enemy: {
          enemyId: 'monster.common-1',
          name: '小怪A',
          drops: [{ itemId: 'currency.spirit-stone', dropChance: 1.0, minQuantity: 1, maxQuantity: 5 }],
        },
        randomSpawns: [],
        eliteEnemies: [],
        bossEnemies: [],
      },
    ],
    actions: [],
    items: [
      { itemId: 'item.storage-bag.broken', name: '破损的储物袋' },
    ],
  })

  // 1. 灵石
  const spiritStoneResult = resolveItemSources('currency.spirit-stone')
  assert.equal(spiritStoneResult.monsters.length, 0, '灵石不应直接平铺怪物列表')
  assert.ok(spiritStoneResult.generals.length >= 4, '灵石应提供四大核心概括途径')
  assert.ok(spiritStoneResult.generals.some(g => g.title.includes('妖兽')), '应包含妖兽讨伐概括')
  assert.ok(spiritStoneResult.generals.some(g => g.title.includes('储物袋')), '应包含储物袋开启概括')

  // 2. 功德
  const gongdeResult = resolveItemSources('item.gongde')
  assert.equal(gongdeResult.monsters.length, 0, '功德不应直接平铺怪物列表')
  assert.ok(gongdeResult.generals.length >= 2, '功德应提供储物袋与天道机缘途径')

  // 2b. 功德·绑定：覆盖每日签到与邀友/论道采纳，不含组队/宗门误导文案
  const boundGongdeResult = resolveItemSources('item.gongde-bound')
  assert.equal(boundGongdeResult.generals.length, 2)
  assert.ok(boundGongdeResult.generals.some(g => g.title.includes('签到')), '绑定功德应包含每日仙途签到来源')
  assert.ok(boundGongdeResult.generals.some(g => g.title.includes('邀友') && g.title.includes('论道')), '绑定功德应包含邀友与论道采纳来源')
  assert.equal(boundGongdeResult.generals.some(g => g.desc.includes('队伍') || g.desc.includes('宗门')), false)

  // 3. 觉醒石从储物袋正常反查出 packs
  const awakeningResult = resolveItemSources('item.awakening-stone')
  assert.ok(awakeningResult.packs.length >= 1, '觉醒石应查出破损储物袋开启渠道')
  assert.equal(awakeningResult.packs[0].packItemId, 'item.storage-bag.broken')
  assert.equal(awakeningResult.packs[0].chanceText, '0.1%')
  assert.ok(awakeningResult.generals.some(g => g.title.includes('商店')), '觉醒石应包含系统商店功德兑换来源')

  // 5. 太初月令具备礼包/商店/坊市获取说明
  const mcResult = resolveItemSources('item.monthly-card')
  assert.ok(mcResult.generals.length >= 1, '太初月令应具备通用获取途径说明')

  // 4. 破损的储物袋概括为「所有妖兽均有掉落」，不逐只列举妖兽
  const bagResult = resolveItemSources('item.storage-bag.broken')
  assert.equal(bagResult.monsters.length, 0, '储物袋不应逐只平铺怪物列表')
  assert.equal(bagResult.totalMonstersCount, 0)
  assert.ok(bagResult.generals.some(g => g.title.includes('所有妖兽均有掉落')), '应包含所有妖兽均有掉落概括')
})

test('resolveItemSourcesAsideCard: 无产出物品返回 null，有产出物品生成 jade AsideCard', () => {
  setMockState({
    encounters: [],
    actions: [],
    items: [],
  })

  const nullCard = resolveItemSourcesAsideCard('item.unknown-nonexistent')
  assert.equal(nullCard, null, '无任何来源时不渲染副卡片')

  setMockState({
    encounters: [
      {
        encounterId: 'enc.test',
        name: '测试',
        enemy: {
          enemyId: 'monster.test',
          name: '测试妖兽',
          drops: [{ itemId: 'item.real-material', dropChance: 0.1, minQuantity: 1, maxQuantity: 1 }],
        },
        randomSpawns: [],
        eliteEnemies: [],
        bossEnemies: [],
      },
    ],
    actions: [],
    items: [],
  })

  const card = resolveItemSourcesAsideCard('item.real-material')
  assert.ok(card !== null, '有来源时应生成 AsideCard')
  assert.equal(card.tone, 'jade')
  assert.equal(card.id, 'aside-item-sources-item.real-material')
  assert.ok(card.content !== undefined)
})

test('resolveItemSources: 关联大世界采集、妖兽与追忆副本地点，并过滤未感知隐藏节点', () => {
  setMockState({
    encounters: [
      {
        encounterId: 'enc.mist-wolf',
        name: '迷雾林',
        enemy: {
          enemyId: 'monster.mist-wolf',
          name: '雾煞狼',
          tier: 2,
          level: 15,
          drops: [{ itemId: 'item.mist-herb', dropChance: 0.35, minQuantity: 1, maxQuantity: 2 }],
        },
        randomSpawns: [],
        eliteEnemies: [],
        bossEnemies: [],
      },
    ],
    actions: [
      {
        id: 'explore.pick-mist-herb',
        name: '采摘 雾灵草',
        type: 'exploration',
        technique: 'gathering',
        level: 10,
        durationSeconds: 10,
        yields: [{ kind: 'item', id: 'item.mist-herb', amount: 1, per: 'repeat' }],
      },
    ],
    dungeons: [
      {
        dungeonId: 'dungeon.mist-ruin',
        name: '追忆·雾墟',
        clearLootTable: [
          { itemId: 'item.mist-herb', kind: 'guaranteed', minQuantity: 2, maxQuantity: 4, dropChance: 1, minDifficulty: 0 },
        ],
      },
    ],
    maps: [
      {
        mapId: 'map.qingzhou',
        name: '青州',
        nodes: [
          {
            nodeId: 'node.mist-forest',
            name: '迷雾森林',
            availableActionIds: ['explore.pick-mist-herb'],
            encounterIds: ['enc.mist-wolf'],
            dungeonIds: ['dungeon.mist-ruin'],
          },
          {
            nodeId: 'node.secret-valley',
            name: '隐秘灵谷',
            hidden: true,
            requirements: { consciousness: 50 },
            availableActionIds: ['explore.pick-mist-herb'],
          },
        ],
      },
    ],
    combat: { consciousnessLevel: 20 },
    world: { nodeId: 'node.mist-forest' },
    items: [],
  })

  // 神识不足 50 且未驻留隐秘灵谷：仅返回迷雾森林
  const lowSense = resolveItemSources('item.mist-herb')
  assert.equal(lowSense.gatherings.length, 1)
  assert.deepEqual(
    lowSense.gatherings[0].locations?.map(l => l.nodeId),
    ['node.mist-forest'],
    '未感知隐藏节点不应出现在来源地点中',
  )
  assert.deepEqual(
    lowSense.monsters[0].locations?.map(l => l.nodeId),
    ['node.mist-forest'],
    '妖兽掉落应通过 encounterIds 关联出没地点',
  )
  assert.deepEqual(
    lowSense.dungeons[0].locations?.map(l => l.nodeId),
    ['node.mist-forest'],
    '追忆副本应通过 dungeonIds 关联所在地点',
  )

  // 神识 > 50：隐藏节点自动显现
  setMockState({ combat: { consciousnessLevel: 51 } })
  const highSense = resolveItemSources('item.mist-herb')
  assert.deepEqual(
    highSense.gatherings[0].locations?.map(l => l.nodeId),
    ['node.mist-forest', 'node.secret-valley'],
    '神识满足感知条件后应展示全部采集地点',
  )

  // 含根基加成的有效神识口径（GA-PEND-039 裁定）：基础 40 + 根基 25 点 → 有效 50，恰好等于门槛不满足严格大于，仍不显现
  setMockState({ combat: { consciousnessLevel: 40 }, stats: { genjiPoints: 25 } })
  const boundarySense = resolveItemSources('item.mist-herb')
  assert.deepEqual(
    boundarySense.gatherings[0].locations?.map(l => l.nodeId),
    ['node.mist-forest'],
    '有效神识恰好等于门槛时不满足严格大于判定，隐藏节点仍不显现',
  )

  // 基础 40 + 根基 30 点 → 有效 52 > 50：根基加成计入后隐藏节点显现（旧口径按基础 40 会误判不可见）
  setMockState({ combat: { consciousnessLevel: 40 }, stats: { genjiPoints: 30 } })
  const genjiSense = resolveItemSources('item.mist-herb')
  assert.deepEqual(
    genjiSense.gatherings[0].locations?.map(l => l.nodeId),
    ['node.mist-forest', 'node.secret-valley'],
    '根基加成计入有效神识后应感知隐藏节点',
  )
})

test('resolveItemSources: 节点 availableActionIds 漏配时仍按行动 availableNodeIds 白名单补全地点来源，且不误挂全图常驻行动', () => {
  setMockState({
    encounters: [],
    dungeons: [],
    maps: [
      {
        mapId: 'map.test-whitelist',
        name: '测试山脉',
        nodes: [
          {
            nodeId: 'node.omitted-node',
            name: '漏配药坡',
            // 故意留空 availableActionIds，验证白名单补漏
            availableActionIds: [],
            encounterIds: [],
            dungeonIds: [],
          },
        ],
      },
    ],
    actions: [
      {
        id: 'explore.gather-whitelist-herb',
        name: '采集 白名单灵草',
        type: 'exploration',
        technique: 'gathering',
        availableNodeIds: ['node.omitted-node'],
        yields: [{ kind: 'item', id: 'item.whitelist-herb', amount: 1 }],
      },
      {
        id: 'craft.global-pill',
        name: '炼制 全图丹药',
        type: 'alchemy',
        technique: 'alchemy',
        // 无 availableNodeIds 的全图行动不得被挂到具体节点下
        yields: [{ kind: 'item', id: 'item.whitelist-herb', amount: 1 }],
      },
    ],
    combat: { consciousnessLevel: 10 },
    world: { nodeId: 'node.omitted-node' },
    items: [],
  })

  const result = resolveItemSources('item.whitelist-herb')
  assert.equal(result.gatherings.length, 1)
  assert.deepEqual(
    result.gatherings[0].locations?.map(l => l.nodeId),
    ['node.omitted-node'],
    '节点漏写 availableActionIds 时应通过行动白名单补全采集地点',
  )
  assert.equal(result.crafting.length, 1)
  assert.equal(result.crafting[0].locations, undefined, '无白名单的全图制造行动不得生成地点来源')
})
