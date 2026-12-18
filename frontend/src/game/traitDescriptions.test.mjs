import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
const {
  formatTraitDescription,
  summarizeTraitEffects,
  TRAIT_DEFINITIONS,
  areTraitsMutuallyExclusive,
  findMutuallyExclusiveTrait,
  resolveEnhancementBlessingPreview,
  resolveEquippedTraitLevels,
} = await import('./combatConstants.ts')

test('装配汇总按等级累加，惩罚先合并再折算，混合特质保留机制名', () => {
  const result = summarizeTraitEffects([
    { def: TRAIT_DEFINITIONS['trait.kurongchangqingjue'], level: 3 },
    { def: TRAIT_DEFINITIONS['trait.yaodutongyuan'], level: 1 },
    { def: TRAIT_DEFINITIONS['trait.fufatianming'], level: 3 },
    { def: TRAIT_DEFINITIONS['trait.yangjianshu'], level: 1 },
    { def: TRAIT_DEFINITIONS['trait.xunhuo'], level: 2 },
    { def: TRAIT_DEFINITIONS['trait.luhuochunshu'], level: 1 },
    { def: TRAIT_DEFINITIONS['trait.wenguzhixin'], level: 2 },
  ])
  assert.ok(result.modifiers.includes('最大生命提升 130%'))
  assert.ok(result.modifiers.includes('增伤降低 28.57%'))
  assert.ok(result.modifiers.includes('符箓增伤提升 11%'))
  assert.ok(result.modifiers.includes('炼丹速度提升 38%'))
  assert.match(result.modifiers.join('、'), /技艺经验与伴生底蕴获取提升 42%/)
  assert.deepEqual(result.mechanisms.map(def => def.name), ['符法·天命', '养剑术'])
})

test('特质描述：Lv.1 返回出厂自动生成描述（韵文 + 机制）', () => {
  assert.equal(Object.keys(TRAIT_DEFINITIONS).length, 71)
  for (const [id, meta] of Object.entries(TRAIT_DEFINITIONS)) {
    assert.equal(formatTraitDescription(id, 1), meta.description)
    // 双层结构：韵文一句在前、机制叙述在后，禁止韵文夹带机制条款
    assert.ok(meta.flavor.length > 0, `${id} 缺少韵文`)
    assert.ok(meta.description.startsWith(meta.flavor), `${id} 描述须以韵文起句`)
  }
})

test('战斗流派：显示快引导固定冷却代价、慢引导双成长和擎天固定数值', () => {
  assert.match(formatTraitDescription('trait.wobudaole', 20), /提升 975%.*降低 100 点/)
  assert.match(formatTraitDescription('trait.bietingzhiyindao', 20), /降低 390%.*提升 390%/)
  assert.equal(formatTraitDescription('trait.qingtianzhinu', 20), formatTraitDescription('trait.qingtianzhinu', 1))
  for (const [level, pct] of [[1, 100], [2, 105], [3, 110], [20, 195]]) {
    assert.ok(formatTraitDescription('trait.shiyingzhuangjia', level).includes(`${pct}%`))
    assert.deepEqual(formatTraitDescription('trait.shenhuawuyue', level).match(/[\d.]+%/g),
      [`${pct}%`, '50%', `${pct / 10}%`, `${pct / 20}%`])
  }
})

test('特质描述：纯正向特质升级按 5%/级线性成长', () => {
  // 天生蛮力 (Q1)：物理攻击提升 5% -> Lv.2 5.25% -> Lv.3 5.5%
  assert.equal(
    formatTraitDescription('trait.tianshengmanli', 2),
    '骨壮筋强撼岳峦。物理攻击提升 5.25%'
  )
  assert.equal(
    formatTraitDescription('trait.tianshengmanli', 3),
    '骨壮筋强撼岳峦。物理攻击提升 5.5%'
  )
})

test('特质描述：机制特质升级时长与受击威胁转化提升', () => {
  // 看不到我：持续 10 秒 -> Lv.2 10.5 秒，有效威胁归零
  assert.equal(
    formatTraitDescription('trait.bukandaowo', 2),
    '身遁虚无匿形迹。开战后获得「隐身」，持续 10.5 秒：自身有效威胁归零，敌方几乎不再将你选为攻击目标'
  )
  // 力微饭否：100% -> Lv.2 105%
  assert.equal(
    formatTraitDescription('trait.liweifanfou', 2),
    '不动如山撼未动。受到伤害时，按该次攻击原始伤害（减免前）的 105% 累积自身威胁'
  )
})

test('特质描述：双刃剑特质升级时正向增益提升，负面惩罚锁定不变', () => {
  // 1. 万剑归一：物攻/暴击/破招提升，最大生命降低 25% 锁定，物理与术法减伤 -15 点锁定
  assert.equal(
    formatTraitDescription('trait.wanjianguiyi', 1),
    '绝意一剑无死生。物理攻击提升 60%、暴击提升 50%、破招提升 45%、最大生命降低 25%、受到的物理与术法伤害增加 15%'
  )
  assert.equal(
    formatTraitDescription('trait.wanjianguiyi', 2),
    '绝意一剑无死生。物理攻击提升 63%、暴击提升 52.5%、破招提升 47.25%、最大生命降低 25%、受到的物理与术法伤害增加 15%'
  )
  assert.equal(
    formatTraitDescription('trait.wanjianguiyi', 10),
    '绝意一剑无死生。物理攻击提升 87%、暴击提升 72.5%、破招提升 65.25%、最大生命降低 25%、受到的物理与术法伤害增加 15%'
  )

  // 2. 不动明王：双抗/生命提升，双攻实际降幅锁定
  assert.equal(
    formatTraitDescription('trait.budongmingwang', 2),
    '明王镇世不动尊。物理护甲与法术抗性各提升 115.5%、最大生命提升 89.25%、物理攻击与术法攻击各降低 46.15%'
  )

  // 3. 药毒同源：回复/生命提升，全伤害增幅 -25 点锁定
  assert.equal(
    formatTraitDescription('trait.yaodutongyuan', 2),
    '药毒归一逆生死。生命自动回复与灵力自动回复各提升 168%、最大生命提升 78.75%、增伤降低 20%'
  )

  // 4. 九幽噬灵：术攻/灵力/暴击提升，护甲降低 30%、闪避降低 25% 锁定
  assert.equal(
    formatTraitDescription('trait.jiuyoushiling', 2),
    '九幽吞噬逆天穹。术法攻击提升 63%、最大灵力提升 78.75%、暴击提升 42%、物理护甲降低 30%、闪避降低 25%'
  )

  // 5. 天煞狂骨：双攻/暴击提升，回复降低 50%、免爆降低 25% 锁定
  assert.equal(
    formatTraitDescription('trait.tianshekuanggu', 2),
    '天煞孤星命入骨。物理攻击与术法攻击各提升 47.25%、暴击提升 63%、生命自动回复降低 50%、免爆降低 25%'
  )

  // 6. 厚土坤舆身：双抗/生命提升，双攻实际降幅锁定
  assert.equal(
    formatTraitDescription('trait.houtukunyushen', 2),
    '坤舆厚德载千钧。物理护甲与法术抗性各提升 73.5%、最大生命提升 57.75%、物理攻击与术法攻击各降低 26.09%'
  )

  // 7. 烈阳狂战骨：物攻/暴击破招提升，最大生命降低 15% 锁定
  assert.equal(
    formatTraitDescription('trait.lieyangkuangzhangu', 2),
    '烈阳燃尽生与死。物理攻击提升 44.63%、暴击与破招各提升 36.75%、最大生命降低 15%'
  )

  // 8. 冥海噬魂体：术攻/灵力/暴击提升，护甲降低 20% 锁定
  assert.equal(
    formatTraitDescription('trait.minghaishihunti', 2),
    '冥海无涯纳万川。术法攻击提升 44.63%、最大灵力提升 52.5%、暴击提升 31.5%、物理护甲降低 20%'
  )

  // 9. 枯荣长青诀：回复/生命提升，全伤害增幅 -15 点锁定
  assert.equal(
    formatTraitDescription('trait.kurongchangqingjue', 2),
    '一枯一荣皆生机。生命自动回复与灵力自动回复各提升 115.5%、最大生命提升 52.5%、增伤降低 13.04%'
  )
})

test('机制特质：等级成长只提升收益，固定惩罚与持续时间不变', () => {
  assert.match(formatTraitDescription('trait.chujian', 3), /660%，持续 2 秒/)
  assert.match(formatTraitDescription('trait.yusuzebuda', 3), /行动速度提升 110%，增伤与治疗增幅各降低 50%/)
  assert.match(formatTraitDescription('trait.woyaodashige', 3), /增伤提升 11%、免伤提升 9\.91%/)
  assert.match(formatTraitDescription('trait.dantiaowang', 3), /增伤提升 22%、免伤提升 18\.03%、暴击伤害提升 22%、行动速度提升 22%/)
  assert.match(formatTraitDescription('trait.xuyi', 3), /实际伤害按 110% 积为/)
  assert.match(formatTraitDescription('trait.ranhun', 3), /实际伤害的 2\.2%.*1 点.*5 秒/)
  assert.equal(TRAIT_DEFINITIONS['trait.xuyi'].quality, 6)
  assert.equal(TRAIT_DEFINITIONS['trait.ranhun'].cost, 16)
  assert.equal(TRAIT_DEFINITIONS['trait.jianyuxin'].quality, 5)
  assert.equal(TRAIT_DEFINITIONS['trait.jianyuxin'].cost, 12)
  assert.match(formatTraitDescription('trait.jianyuxin', 1), /物理攻击与术法攻击各提升 5%/)
  assert.match(formatTraitDescription('trait.jianyuxin', 1), /拥有「移形」时，伤害型技能的主要目标无视威胁随机选取/)
  assert.match(formatTraitDescription('trait.jianyuxin', 3), /物理攻击与术法攻击各提升 5\.5%/)
  assert.equal(TRAIT_DEFINITIONS['trait.huoshen'].quality, 5)
  assert.equal(TRAIT_DEFINITIONS['trait.huoshen'].cost, 12)
  assert.match(formatTraitDescription('trait.huoshen', 1), /火属性增伤提升 10%/)
  assert.match(formatTraitDescription('trait.huoshen', 2), /火属性增伤提升 10\.5%/)
  assert.match(formatTraitDescription('trait.huoshen', 3), /火属性增伤提升 11%/)

  // 9 项新流派特质（阵法、符修、蓄剑、护盾卖血、闪避移形）
  assert.match(formatTraitDescription('trait.zhenfadashi', 2), /阵法增伤提升 210%、技能增幅与普攻增幅各降低 83\.33%/)
  assert.match(formatTraitDescription('trait.fufaji', 2), /符箓冷却时间缩短 80\.77%，符箓灵力消耗变为 400%（不随等级成长）/)
  assert.match(formatTraitDescription('trait.fufapozhen', 3), /暴击提升 11%、暴击伤害提升 11%/)
  assert.equal(TRAIT_DEFINITIONS['trait.fufatiangang'].quality, 3)
  assert.equal(TRAIT_DEFINITIONS['trait.fufatiangang'].cost, 8)
  assert.match(formatTraitDescription('trait.fufatiangang', 3), /符箓增伤提升 33%/)
  assert.match(formatTraitDescription('trait.fufatianming', 3), /符箓增伤提升 11%/)
  assert.match(formatTraitDescription('trait.yangjianshu', 3), /物理攻击提升 33%、暴击提升 33%、暴击伤害提升 33%/)
  assert.match(formatTraitDescription('trait.cangfeng', 3), /技能增幅提升 11%/)
  assert.equal(TRAIT_DEFINITIONS['trait.xueqihuadun'].quality, 6)
  assert.equal(TRAIT_DEFINITIONS['trait.xueqihuadun'].cost, 20)
  assert.match(formatTraitDescription('trait.xueqihuadun', 3), /超出 20% 最大生命.*按 110% 转化为战内永久护盾.*不受治疗增幅加成/)
  assert.equal(TRAIT_DEFINITIONS['trait.shanshenbu'].quality, 5)
  assert.equal(TRAIT_DEFINITIONS['trait.shanshenbu'].cost, 15)
  assert.match(formatTraitDescription('trait.shanshenbu', 1), /每 3 秒最多触发一次/)
  assert.match(formatTraitDescription('trait.shanshenbu', 20), /每 1\.5 秒最多触发一次/)
})

test('特质描述：机制特质的 Buff 元数据保持完整（副卡渲染依赖）', () => {
  assert.equal(TRAIT_DEFINITIONS['trait.bukandaowo'].buff?.buffId, 'buff.yinshen')
  assert.equal(TRAIT_DEFINITIONS['trait.bukandaowo'].buff?.threatPoints, -100)
  assert.equal(TRAIT_DEFINITIONS['trait.shanshenbu'].buff?.buffId, 'buff.yixing')
  assert.equal(TRAIT_DEFINITIONS['trait.yangjianshu'].buff?.attackPowerPostRatio, 0.3)
  assert.equal(TRAIT_DEFINITIONS['trait.ranhun'].buff?.fireSpellDamagePerSecond, 1)
  assert.equal(TRAIT_DEFINITIONS['trait.shengjizhanfang'].buff?.buffId, 'buff.shengjizhanfang')
  assert.match(formatTraitDescription('trait.shengjizhanfang', 3), /按 110% 积为「生机绽放」层数.*每秒消耗全部层数/)
})

test('技艺特质：16 项成长、互斥与万机之神的赐福 A2 锁定口径一致', () => {
  // 流水线与慢工出细活互斥；与万机之神的赐福不互斥
  assert.equal(areTraitsMutuallyExclusive('trait.liushuixian', 'trait.manggongchuxihuo'), true)
  assert.equal(areTraitsMutuallyExclusive('trait.manggongchuxihuo', 'trait.liushuixian'), true)
  assert.equal(areTraitsMutuallyExclusive('trait.liushuixian', 'trait.wanjizhishendecifu'), false)
  assert.equal(findMutuallyExclusiveTrait(['trait.liushuixian'], 'trait.manggongchuxihuo'), 'trait.liushuixian')
  assert.equal(findMutuallyExclusiveTrait(['trait.liushuixian'], 'trait.wanjizhishendecifu'), null)

  // 流水线 Lv.20 速度成长至 390%，零感悟锁定
  assert.match(formatTraitDescription('trait.liushuixian', 20), /提升 390%/)
  assert.match(formatTraitDescription('trait.liushuixian', 20), /不再获得任何感悟/)

  // 慢工出细活 Lv.20 期望成品成长至 39%，耗时 3 倍锁定
  assert.match(formatTraitDescription('trait.manggongchuxihuo', 20), /最终耗时变为 3 倍/)
  assert.match(formatTraitDescription('trait.manggongchuxihuo', 20), /期望成品数量提升 39%/)

  // 万机之神的赐福 A2：10% 护级锁定不成长，1% 跳 2 级在 Lv.20 成长至 1.95%，灵石翻倍锁定
  const lv20Desc = formatTraitDescription('trait.wanjizhishendecifu', 20)
  assert.match(lv20Desc, /灵石消耗翻倍/)
  assert.match(lv20Desc, /10% 概率（锁定）消耗 3 倍保护材料/)
  assert.match(lv20Desc, /1\.95% 概率改为直接提升 2 级/)

  const lv20Map = resolveEquippedTraitLevels(['trait.wanjizhishendecifu'], [{ id: 'trait.wanjizhishendecifu', level: 20 }])
  const preview = resolveEnhancementBlessingPreview(lv20Map)
  assert.equal(preview.active, true)
  assert.equal(preview.spiritStoneMultiplier, 2)
  assert.equal(preview.protectNoDropRate, 0.1)
  assert.ok(Math.abs(preview.doubleUpgradeRate - 0.0195) < 1e-12)
})
