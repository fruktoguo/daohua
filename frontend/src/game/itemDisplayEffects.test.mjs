import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { renderToStaticMarkup } from 'react-dom/server'

// esbuild 动态 bundle ItemDisplay.tsx 导出纯逻辑解析函数
const tempOut = path.join(tmpdir(), `daohua-item-display-test-${Date.now()}.mjs`)
await build({
  entryPoints: [path.resolve(process.cwd(), 'frontend/src/components/ItemDisplay.tsx')],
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
      name: 'mock-i18n-and-stores',
      setup(b) {
        b.onResolve({ filter: /^\.\.\/i18n$/ }, args => ({ path: args.path, namespace: 'mock-i18n' }))
        b.onResolve({ filter: /gameStore$/ }, args => ({ path: args.path, namespace: 'mock-store' }))
        b.onResolve({ filter: /itemSources$/ }, args => ({ path: args.path, namespace: 'mock-sources' }))
        b.onResolve({ filter: /^\.\.\/network\/apiClient$/ }, args => ({ path: args.path, namespace: 'mock-api' }))
        b.onResolve({ filter: /itemIcons/ }, args => ({ path: args.path, namespace: 'mock-icons' }))
        b.onResolve({ filter: /^\.\/FloatingPopover$/ }, args => ({ path: args.path, namespace: 'mock-popover' }))
        b.onResolve({ filter: /^\.\/ItemActionMenu$/ }, args => ({ path: args.path, namespace: 'mock-action-menu' }))
        b.onResolve({ filter: /^\.\/PillLabel$/ }, args => ({ path: args.path, namespace: 'mock-pill' }))
        b.onResolve({ filter: /^\.\/StatGlyph$/ }, args => ({ path: args.path, namespace: 'mock-glyph' }))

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
              export const getT = () => (key, params) => {
                const parts = key.split('.');
                const template = getByPath(zhCN, parts);
                if (typeof template !== 'string') return key;
                if (!params) return template;
                return template.replace(/\\{([^}]+)\\}/g, (_, paramKey) => {
                  return params[paramKey] !== undefined ? String(params[paramKey]) : '{' + paramKey + '}';
                });
              };
              export const useT = getT;
              export const useI18nStore = { getState: () => ({ language: 'zh' }) };
              export const hasTranslation = () => true;
            `,
            loader: 'js',
            resolveDir: path.resolve(process.cwd(), 'frontend/src/components'),
          }
        })

        b.onLoad({ filter: /.*/, namespace: 'mock-store' }, () => ({
          contents: `
            export const useGameStore = {
              getState: () => ({
                items: [],
                equipment: [],
                abilities: [],
                marketStats: {},
              }),
            };
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-api' }, () => ({
          contents: `
            export const marketStatsKey = () => '';
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-icons' }, () => ({
          contents: `
            export const resolveItemIconUrl = () => undefined;
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-action-menu' }, () => ({
          contents: `
            export const ItemActionMenuPopover = ({ children }) => children;
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-popover' }, () => ({
          contents: `
            export const FloatingPopover = () => null;
            export const FloatingInfoCard = () => null;
            export const FloatingTooltip = () => null;
            export const createDescriptionAsideCard = () => null;
            export const createProgressAsideCard = () => null;
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-pill' }, () => ({
          contents: `
            export const PillBonusLabel = (props) => ({ type: 'PillBonusLabel', props });
            export const PillStatLabel = () => null;
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-glyph' }, () => ({
          contents: `
            export const StatGlyph = (props) => ({ type: 'StatGlyph', props });
            export const resolveStatGlyph = () => undefined;
          `,
          loader: 'js',
        }))

        b.onLoad({ filter: /.*/, namespace: 'mock-sources' }, () => ({
          contents: `
            export const resolveItemSources = () => ({ itemId: '', monsters: [], crafting: [], gatherings: [], packs: [], generals: [], totalMonstersCount: 0 });
            export const resolveItemSourcesAsideCard = () => null;
          `,
          loader: 'js',
        }))
      },
    },
  ],
})

const { extractEquipmentBonusItems, resolveEquipmentPassiveAsideCards, describeItemEffects, describeEquipmentEffects, resolveItemAsideCards, extractBuffBonusItems, ItemTile } = await import(pathToFileURL(tempOut).href)

test('ItemTile: 只有强化满级的战斗装备和生活工具渲染流光层', () => {
  const sword = { category: 'weapon', itemId: 'equipment.qingfeng-sword', name: '青锋剑' }
  const tool = { category: 'tool-gathering', itemId: 'equipment.tool-herb-hoe', name: '桃木铲' }
  const material = { category: 'mineral', itemId: 'item.refined-iron', name: '百炼铁' }
  const lightLayers = (item, enhancementLevel) => ItemTile({
    ...item, enhancementLevel, className: 'inventory-cell', rarity: 'mundane',
  }).props.children.filter(child => child?.props?.className === 'item-tile-max-light')

  assert.deepEqual(lightLayers(sword, 19), [])
  assert.deepEqual(lightLayers(tool, 19), [])
  assert.deepEqual(lightLayers(material), [])
  assert.deepEqual(lightLayers(sword, 20).map(layer => layer.props['aria-hidden']), ['true'])
  assert.deepEqual(lightLayers(tool, 20).map(layer => layer.props['aria-hidden']), ['true'])
})

test('describeItemEffects: 战斗药品（如止血散）从 buffEffects 提取持续时间与冷却', () => {
  const zhixueItem = {
    itemId: 'item.zhixue-powder',
    name: '止血散',
    category: 'consumable',
    subCategory: 'pill',
    cooldownSeconds: 60,
    durationSeconds: 0,
    buffEffects: [
      {
        buffId: 'buff.zhixue',
        name: '止血散·回春',
        durationSeconds: 30,
        hpRegen: 36,
      },
    ],
  }

  const lines = describeItemEffects(zhixueItem)
  assert.ok(lines.length >= 2, '止血散应生成持续时间与冷却等效果行')

  const durationLine = lines.find(l => l.key === 'item-duration')
  assert.ok(durationLine, '应包含 item-duration 标签')
  assert.equal(durationLine.props.value, '30秒')
  assert.equal(durationLine.props.label, '持续时间')

  const cdLine = lines.find(l => l.key === 'item-cd')
  assert.ok(cdLine, '应包含 item-cd 标签')
  assert.equal(cdLine.props.value, '60s')
})

test('describeItemEffects: 技艺增益物品（定神香、淬灵粉）展示加成与持续时间', () => {
  const dingshen = {
    itemId: 'item.dingshen-incense',
    name: '定神香',
    category: 'consumable',
    durationSeconds: 300,
    techniqueSpeedRatio: 0.3,
  }

  const dingshenLines = describeItemEffects(dingshen)
  const speedLine = dingshenLines.find(l => l.key === 'item-technique-speed')
  assert.ok(speedLine, '定神香主卡片应包含技艺速度行')
  assert.equal(speedLine.props.label, '技艺速度')
  assert.equal(speedLine.props.value, '+30%')

  const durationLine = dingshenLines.find(l => l.key === 'item-duration')
  assert.ok(durationLine, '定神香主卡片应包含持续时间行')
  assert.equal(durationLine.props.value, '300秒')

  const cuiling = {
    itemId: 'item.cuiling-powder',
    name: '淬灵粉',
    category: 'consumable',
    durationSeconds: 300,
    enhancementSuccessBonus: 0.03,
  }

  const cuilingLines = describeItemEffects(cuiling)
  const enhanceLine = cuilingLines.find(l => l.key === 'item-enhancement-success')
  assert.ok(enhanceLine, '淬灵粉主卡片应包含强化成功率行')
  assert.equal(enhanceLine.props.label, '强化成功率')
  assert.equal(enhanceLine.props.value, '+3%')
})

test('resolveItemAsideCards: 技艺增益与强化物品生成规范的副卡片', () => {
  const dingshen = {
    itemId: 'item.dingshen-incense',
    name: '定神香',
    category: 'consumable',
    durationSeconds: 300,
    techniqueSpeedRatio: 0.3,
  }

  const cards = resolveItemAsideCards(dingshen)
  assert.equal(cards.length, 1, '定神香应生成 1 张技艺速度副卡片')
  assert.equal(cards[0].id, 'aside-technique-item.dingshen-incense')
  assert.equal(cards[0].subtitle, '持续 300 秒')
  assert.equal(cards[0].title, '定神香')

  const cuiling = {
    itemId: 'item.cuiling-powder',
    name: '淬灵粉',
    category: 'consumable',
    durationSeconds: 300,
    enhancementSuccessBonus: 0.03,
  }

  for (const [item, expected] of [
    [dingshen, '+30%→+31.8%'],
    [cuiling, '+3%→+3.18%'],
    [{ ...dingshen, techniqueSpeedRatio: 0, alchemyMultiplier: 1.2 }, '+20%→+21.2%'],
  ]) {
    assert.ok(describeItemEffects(item, { sustainedPoints: 6 }).some(line => line.props.value === expected))
    assert.equal(resolveItemAsideCards(item, undefined, 6)[0].content.props.items[0].value, expected)
    assert.equal(resolveItemAsideCards(item)[0].content.props.items[0].value, expected.split('→')[0])
  }
  const cuilingCards = resolveItemAsideCards(cuiling)
  assert.equal(cuilingCards.length, 1, '淬灵粉应生成 1 张强化成功率副卡片')
  assert.equal(cuilingCards[0].id, 'aside-enhancement-item.cuiling-powder')
  assert.equal(cuilingCards[0].subtitle, '持续 300 秒')
})

test('resolveItemAsideCards: 战斗药品 Buff 副卡片显示持续时间副标题', () => {
  const zhixue = {
    itemId: 'item.zhixue-powder',
    name: '止血散',
    category: 'consumable',
    buffEffects: [
      {
        buffId: 'buff.zhixue',
        name: '止血散·回春',
        durationSeconds: 30,
        hpRegen: 36,
      },
    ],
  }

  const cards = resolveItemAsideCards(zhixue)
  assert.equal(cards.length, 1, '止血散应生成 1 张 Buff 副卡片')
  assert.equal(cards[0].id, 'aside-buff-止血散·回春')
  assert.equal(cards[0].subtitle, '持续 30 秒')
})

test('describeItemEffects: 天雷与血煞在主卡片自身内部展示全部机制，迷踪展示队伍范围', () => {
  const tianleiItem = {
    itemId: 'item.tianlei-formation-disk',
    name: '天雷阵盘',
    category: 'consumable',
    subCategory: 'formation',
    durationSeconds: 300,
  }
  const tianleiLines = describeItemEffects(tianleiItem)
  assert.ok(tianleiLines.some(l => l.key === 'item-formation-scope' && l.props.value === '自身'), '天雷阵盘应标明自身')
  assert.ok(tianleiLines.some(l => l.key === 'item-tianlei-trigger'), '天雷阵盘应包含触发几率行')
  assert.ok(tianleiLines.some(l => l.key === 'item-tianlei-damage'), '天雷阵盘应包含天雷伤害行')
  assert.ok(tianleiLines.some(l => l.key === 'item-tianlei-trigger-cost'), '天雷阵盘应包含触发消耗行')
  assert.ok(tianleiLines.some(l => l.key === 'item-tianlei-cost'), '天雷阵盘应包含维持法力行')

  const xueshaItem = {
    itemId: 'item.xuesha-formation-disk',
    name: '血煞阵盘',
    category: 'consumable',
    subCategory: 'formation',
    durationSeconds: 300,
  }
  const xueshaLines = describeItemEffects(xueshaItem)
  assert.ok(xueshaLines.some(l => l.key === 'item-formation-scope' && l.props.value === '自身'), '血煞阵盘应标明自身')
  assert.ok(xueshaLines.some(l => l.key === 'item-xuesha-trigger'), '血煞阵盘应包含触发几率行')
  assert.ok(xueshaLines.some(l => l.key === 'item-xuesha-damage'), '血煞阵盘应包含伤害公式行')
  assert.ok(xueshaLines.some(l => l.key === 'item-xuesha-lifesteal'), '血煞阵盘应包含吸血转化行')
  assert.ok(xueshaLines.some(l => l.key === 'item-xuesha-cost'), '血煞阵盘应包含维持气血行')

  const mizongItem = {
    itemId: 'item.mizong-formation-disk',
    name: '迷踪阵盘',
    category: 'consumable',
    subCategory: 'formation',
    durationSeconds: 300,
  }
  const mizongLines = describeItemEffects(mizongItem)
  assert.ok(mizongLines.some(l => l.key === 'item-formation-scope' && l.props.value === '队伍'), '迷踪阵盘应标明队伍')
})

test('resolveItemAsideCards: 仅迷踪阵盘生成增益副气泡，天雷与血煞在主卡片自身内部显示不生成副气泡', () => {
  const tianleiItem = {
    itemId: 'item.tianlei-formation-disk',
    name: '天雷阵盘',
    category: 'consumable',
    buffEffects: [{ buffId: 'formation.tianlei', name: '天雷阵', durationSeconds: 300 }],
  }
  const tianleiCards = resolveItemAsideCards(tianleiItem)
  assert.equal(tianleiCards.length, 0, '天雷阵盘不应在右侧生成增益副气泡')

  const xueshaItem = {
    itemId: 'item.xuesha-formation-disk',
    name: '血煞阵盘',
    category: 'consumable',
    buffEffects: [{ buffId: 'formation.xuesha', name: '血煞阵', durationSeconds: 300 }],
  }
  const xueshaCards = resolveItemAsideCards(xueshaItem)
  assert.equal(xueshaCards.length, 0, '血煞阵盘不应在右侧生成增益副气泡')

  const mizongItem = {
    itemId: 'item.mizong-formation-disk',
    name: '迷踪阵盘',
    category: 'consumable',
    buffEffects: [{ buffId: 'formation.mizong', name: '迷踪阵', durationSeconds: 300 }],
  }
  const mizongCards = resolveItemAsideCards(mizongItem)
  assert.equal(mizongCards.length, 1, '迷踪阵盘应在右侧生成 1 张增益副气泡')
  assert.equal(mizongCards[0].id, 'aside-buff-迷踪阵')
})

test('双极实战详情按当前层数显示转化率，不用一级预览值', () => {
  const items = extractBuffBonusItems({ buffId: 'buff.shuangji-yang', stacks: 57 })
  assert.deepEqual(items.map(({ label, value }) => [label, value]), [['术法攻击', '0'], ['物理攻击', '+术法攻击 × 28.5%']])
})

test('extractBuffBonusItems: 阵法 Buff 范围简化为队伍与自身', () => {
  const tianleiItems = extractBuffBonusItems({ buffId: 'formation.tianlei', name: '天雷阵' })
  assert.ok(tianleiItems.length >= 4, '天雷阵应解析出至少 4 项条目')
  assert.equal(tianleiItems[0].label, '布阵范围')
  assert.equal(tianleiItems[0].value, '自身')

  const xueshaItems = extractBuffBonusItems({ buffId: 'formation.xuesha', name: '血煞阵' })
  assert.ok(xueshaItems.length >= 4, '血煞阵应解析出至少 4 项条目')
  assert.equal(xueshaItems[0].label, '布阵范围')
  assert.equal(xueshaItems[0].value, '自身')
  assert.equal(xueshaItems[3].label, '煞血反哺')
  assert.equal(xueshaItems[3].value, '100% 实际伤害吸血')

  const mizongItems = extractBuffBonusItems({ buffId: 'formation.mizong', name: '迷踪阵' })
  assert.ok(mizongItems.length >= 3, '迷踪阵应解析出至少 3 项条目')
  assert.equal(mizongItems[0].value, '队伍')
  assert.equal(mizongItems[1].value, '+10')
  assert.equal(mizongItems[2].value, '+30%')
})

test('奇物强化卡区分冷却点数与线性百分比，保留两位', () => {
  const values = flatStats => describeEquipmentEffects({ slot: 'qiwu', flatStats }, 20).map(line => line.props.value)
  assert.deepEqual(values({ consumableCooldownReductionPoints: 18 }), ['+47.76 点'])
  assert.deepEqual(values({ travelSpeedPoints: 250, searchSpeedPoints: 12 }), ['+663.32%', '+31.84%'])
  assert.deepEqual(values({ consumableSavePoints: 9.5 }), ['+25.21%'])
})

test('describeEquipmentEffects: 强化技艺工具展示随强化缩放的秘法速度与固定强化成功率', () => {
  const hammer = {
    equipmentId: 'equipment.tool-zhenling-hammer',
    name: '玄光镇灵锤',
    slot: 'tool-enhancement',
    tier: 3,
    level: 30,
    techniqueBonus: {
      technique: 'enhancement',
      speedRatio: 0.3,
      enhancementSuccessBonus: 0.07,
    },
  }

  const lines0 = describeEquipmentEffects(hammer, 0)
  assert.equal(lines0.length, 2, '白板玄光镇灵锤应展示装备强化速度与强化成功率两行')
  assert.equal(lines0[0].props.label, '装备强化速度')
  assert.equal(lines0[0].props.value, '+30%')
  assert.equal(lines0[1].props.label, '强化成功率')
  assert.equal(lines0[1].props.value, '+7%')

  // 强化 +10 时：速度按 1.05^10 缩放（48.9%），但强化成功率保持固定 +7% 不缩放
  const lines10 = describeEquipmentEffects(hammer, 10)
  assert.equal(lines10.length, 2)
  assert.equal(lines10[0].props.value, `+${+(0.3 * Math.pow(1.05, 10) * 100).toFixed(1)}%`)
  assert.equal(lines10[1].props.label, '强化成功率')
  assert.equal(lines10[1].props.value, '+7%')
})


test('describeItemEffects: 新增五种战斗符箓（血剑符、怒焰符、定神符、神行符、隐身符）主卡片展示公式、消耗与冷却', () => {
  const jian = {
    itemId: 'item.jian-talisman',
    name: '血剑符',
    category: 'consumable',
    subCategory: 'talisman',
    cooldownSeconds: 60,
    strike: {
      manaCostRatio: 0,
      manaDamageRatio: 0,
      hitpointDamageRatio: 0.2,
      hitpointCostRatio: 0.05,
      spellAttackRatio: 0,
      physicalAttackRatio: 3.2,
      flatDamage: 30,
      damageKind: 'physical',
      element: 'metal',
    },
  }
  const jianLines = describeItemEffects(jian)
  const jianStrike = jianLines.find(l => l.key === 'item-strike')
  const jianHpCost = jianLines.find(l => l.key === 'item-strike-hp-cost')
  assert.ok(jianStrike && String(jianStrike.props.value).includes('320%') && String(jianStrike.props.value).includes('30') && String(jianStrike.props.value).includes('20%'))
  assert.equal(jianLines.find(l => l.key === 'item-strike-cost'), undefined)
  assert.equal(jianHpCost?.props.value, '5%')

  const nuyan = {
    itemId: 'item.nuyan-talisman',
    name: '怒焰符',
    category: 'consumable',
    subCategory: 'talisman',
    cooldownSeconds: 60,
    strike: {
      manaCostRatio: 0.1,
      manaDamageRatio: 0,
      spellAttackRatio: 0,
      element: 'fire',
      targetType: 'allEnemies',
      ranhunSpellAttackRatio: 0.1,
      ranhunBaseStacks: 10,
    },
  }
  const nuyanLines = describeItemEffects(nuyan)
  const nuyanRanhun = nuyanLines.find(l => l.key === 'item-strike-ranhun')
  assert.ok(nuyanRanhun && String(nuyanRanhun.props.value).includes('10%') && String(nuyanRanhun.props.value).includes('10'))

  const dingshen = {
    itemId: 'item.dingshen-talisman',
    name: '定神符',
    category: 'consumable',
    subCategory: 'talisman',
    cooldownSeconds: 60,
    strike: {
      manaCostRatio: 0.05,
      manaDamageRatio: 0,
      spellAttackRatio: 0,
      element: 'none',
      onHitBuff: { buffId: 'buff.mabi', name: '麻痹', durationSeconds: 5, baseStacks: 5 },
    },
  }
  const dingshenLines = describeItemEffects(dingshen)
  const dingshenDebuff = dingshenLines.find(l => l.key === 'item-strike-debuff')
  const dingshenCost = dingshenLines.find(l => l.key === 'item-strike-cost')
  assert.ok(dingshenDebuff && String(dingshenDebuff.props.value).includes('麻痹') && String(dingshenDebuff.props.value).includes('5'))
  assert.equal(dingshenCost?.props.value, '5%')

  const shenxing = {
    itemId: 'item.shenxing-talisman',
    name: '神行符',
    category: 'consumable',
    subCategory: 'talisman',
    cooldownSeconds: 60,
    manaCostRatio: 0.05,
    buffEffects: [{ buffId: 'buff.shenxing', name: '神行', durationSeconds: 60, actionSpeedPoints: 10 }],
  }
  const shenxingLines = describeItemEffects(shenxing)
  assert.equal(shenxingLines.find(l => l.key === 'item-mana-cost')?.props.value, '5%')
  assert.equal(shenxingLines.find(l => l.key === 'item-duration')?.props.value, '60秒')

  const yinshen = {
    itemId: 'item.yinshen-talisman',
    name: '隐身符',
    category: 'consumable',
    subCategory: 'talisman',
    cooldownSeconds: 60,
    manaCostRatio: 0.1,
    buffEffects: [{ buffId: 'buff.yinshen', name: '隐身', durationSeconds: 10, threatPoints: -100 }],
  }
  const yinshenLines = describeItemEffects(yinshen)
  assert.equal(yinshenLines.find(l => l.key === 'item-mana-cost')?.props.value, '10%')
  assert.equal(yinshenLines.find(l => l.key === 'item-duration')?.props.value, '10秒')
})

test('describeItemEffects: 瞬间回复丹药展示自动回血倍率与治疗加成提示', () => {
  const cases = [
    { itemId: 'item.huiyuan-powder', name: '回元散', ratio: 3, expected: '300% 自动回血' },
    { itemId: 'item.xumai-balm', name: '续脉膏', ratio: 4, expected: '400% 自动回血' },
    { itemId: 'item.dahuan-pill', name: '大还丹', ratio: 5, expected: '500% 自动回血' },
  ]
  for (const c of cases) {
    const lines = describeItemEffects({
      itemId: c.itemId,
      name: c.name,
      category: 'consumable',
      subCategory: 'pill',
      cooldownSeconds: 60,
      hitpointRestore: 0,
      hitpointRestoreRegenRatio: c.ratio,
    })
    const hpLine = lines.find(l => l.key === 'item-hp-regen-ratio')
    assert.ok(hpLine, `${c.name} 应展示按自动回血倍率瞬回条目`)
    assert.equal(hpLine.props.value, c.expected)
    assert.ok(String(hpLine.props.tooltip).includes('治疗加成'), `${c.name} 提示应说明受治疗加成增幅`)
  }
})

test('装备详情仅展示专属原点数与一条通用，六件金丹装备被动均可见', () => {
  const items = extractEquipmentBonusItems({ rankedFlatStats: [5, 0, 0], rankedBaseStatRatios: [0, 0.09],
    universalFlatStat: 1, universalBaseStatRatio: 0.005 })
  assert.deepEqual(items.map(i => [i.icon.props.rank, i.label, i.value]), [[0, '', '+5'], [1, '', '9%'], ['universal', '', '<1%+1']])
  const enhanced = extractEquipmentBonusItems({ rankedFlatStats: [76], rankedBaseStatRatios: [0.48] }, 1)
  assert.equal(enhanced[0].value, '50%+80')
  const ranks = extractEquipmentBonusItems({ rankedFlatStats: Array(12).fill(1) })
  assert.equal(new Set(ranks.map(i => i.tone)).size, 12)
  assert.deepEqual(ranks.map(i => renderToStaticMarkup(i.icon).match(/<text[^>]*>([IVX]+)<\/text>/)?.[1]),
    ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'])
  assert.doesNotMatch(renderToStaticMarkup(items[2].icon), /<text/)
  assert.deepEqual([39, 40, 41, 42, 43, 44].map(n => resolveEquipmentPassiveAsideCards(`equipment.jindan-${n}`)[0].title),
    ['镇海', '同心', '窃影', '符引诸阵', '归潮', '明灭'])
})
