import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const {
  formatCombatTriggersText,
  formatSingleCombatTriggerText,
  parseCombatTriggersText,
  parseSingleCombatTriggerText,
} = await import('./triggerTextCodec.ts')
const { describeCombatTriggerList } = await import('./format.ts')
const { areTriggerListsEqual } = await import('./loadoutPresets.ts')

const SAMPLE_CTX = {
  buffs: [
    { id: 'status.shield', name: '护盾' },
    { id: 'buff.zhixue', name: '止血散·回春' },
    { id: 'buff.dup-a', name: '剑意' },
    { id: 'buff.dup-b', name: '剑意' },
  ],
  castingAbilities: [
    { id: 'ability.tiangang-duanyue', name: '天罡断岳' },
    { id: 'ability.leijie', name: '雷劫' },
    { id: 'ability.dup-1', name: '重斩' },
    { id: 'ability.dup-2', name: '重斩' },
  ],
  allowBasicAttackHold: true,
  maxTriggers: 4,
}

describe('triggerTextCodec', () => {
  it('覆盖常见条件类型与 AND/OR 混合组合的 100% 无损往返', () => {
    const triggers = [
      { dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 30 },
      { dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-active', value: 0, abilityId: 'ability.tiangang-duanyue', logic: 'or' },
      { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5 },
      { dependency: 'self', condition: 'buff-stacks', comparator: 'equal', value: 0, buffId: 'status.shield' },
    ]
    const text = formatCombatTriggersText(triggers, SAMPLE_CTX)
    assert.equal(
      text,
      [
        '自身 生命百分比 <= 30%',
        '或 目标 施放技能[天罡断岳] 正在施放',
        '且 目标 剩余读条时间 <= 1.5秒',
        '且 自身 状态[护盾] = 0层',
      ].join('\n'),
    )
    const parsed = parseCombatTriggersText(text, SAMPLE_CTX)
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.triggers, triggers)
  })

  it('重名状态与技能自动使用「名称|ID」消歧，保证精确无损还原', () => {
    const triggers = [
      { dependency: 'self', condition: 'buff-stacks', comparator: 'greater-than-equal', value: 3, buffId: 'buff.dup-b' },
      { dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-inactive-hold-basic', value: 0, abilityId: 'ability.dup-2', logic: 'or' },
    ]
    const text = formatCombatTriggersText(triggers, SAMPLE_CTX)
    assert.equal(
      text,
      '自身 状态[剑意|buff.dup-b] >= 3层\n或 目标 施放技能[重斩|ability.dup-2] 未施放(停普攻)',
    )
    const parsed = parseCombatTriggersText(text, SAMPLE_CTX)
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.triggers, triggers)

    // 未消歧的重名必须返回明确错误并提示候选名称|ID
    const ambiguous = parseSingleCombatTriggerText('自身 状态[剑意] >= 1层', SAMPLE_CTX)
    assert.equal(ambiguous.ok, false)
    assert.match(ambiguous.error, /名称\|标识/)
    assert.match(ambiguous.error, /剑意\|buff\.dup-a/)
  })

  it('覆盖群体聚合、布尔身份、战场时钟与全量别名/分号单行兼容', () => {
    const cases = [
      { dependency: 'battle', condition: 'elapsed-seconds', comparator: 'greater-than-equal', value: 12.5 },
      { dependency: 'enemies', condition: 'alive-count', comparator: 'greater-than-equal', value: 2 },
      { dependency: 'target-enemy', condition: 'is-boss', comparator: 'is-active', value: 1 },
      { dependency: 'enemies', condition: 'has-elite', comparator: 'is-inactive', value: 1 },
      { dependency: 'self', condition: 'silence-status', comparator: 'is-inactive', value: 1 },
      { dependency: 'ally-lowest-hp', condition: 'current-hp-percentage', comparator: 'less-than', value: 45 },
    ]
    for (const rule of cases) {
      const formatted = formatSingleCombatTriggerText(rule, SAMPLE_CTX)
      const parsed = parseSingleCombatTriggerText(formatted, SAMPLE_CTX)
      assert.equal(parsed.ok, true, `格式化文本「${formatted}」应能无损解析`)
      assert.deepEqual(parsed.trigger, rule)
    }

    // 分号单行 + 英文/符号别名 + 无条件字面量
    const oneLine = parseCombatTriggersText(
      'self current-hp-percentage <= 35%; OR target casting-remaining-seconds <= 1.2s; && 战场 战斗时间 >= 5s',
      SAMPLE_CTX,
    )
    assert.equal(oneLine.ok, true)
    assert.equal(oneLine.triggers.length, 3)
    assert.equal(oneLine.triggers[1].logic, 'or')
    assert.equal(oneLine.triggers[1].condition, 'casting-remaining-seconds')
    assert.equal(oneLine.triggers[1].value, 1.2)
    assert.equal(oneLine.triggers[2].logic, undefined)

    assert.deepEqual(parseCombatTriggersText('', SAMPLE_CTX), { ok: true, triggers: [] })
    assert.deepEqual(parseCombatTriggersText('无条件', SAMPLE_CTX), { ok: true, triggers: [] })
    assert.deepEqual(parseCombatTriggersText('none', SAMPLE_CTX), { ok: true, triggers: [] })
  })

  it('单条解析忽略前导逻辑词并拒绝空文本或多条文本', () => {
    const withPrefix = parseSingleCombatTriggerText('或 目标 剩余读条时间 <= 0.8秒', SAMPLE_CTX)
    assert.equal(withPrefix.ok, true)
    assert.deepEqual(withPrefix.trigger, {
      dependency: 'target-enemy',
      condition: 'casting-remaining-seconds',
      comparator: 'less-than-equal',
      value: 0.8,
    })

    const empty = parseSingleCombatTriggerText('   ', SAMPLE_CTX)
    assert.equal(empty.ok, false)
    assert.match(empty.error, /为空/)

    const multi = parseSingleCombatTriggerText('自身 生命百分比 <= 30%\n或 目标 剩余读条时间 <= 1秒', SAMPLE_CTX)
    assert.equal(multi.ok, false)
    assert.match(multi.error, /仅接受 1 条/)
  })

  it('异常格式、越界权限、未知实体与超条数返回带行号的清晰中文错误', () => {
    const noHoldCtx = { ...SAMPLE_CTX, allowBasicAttackHold: false }
    const holdDenied = parseSingleCombatTriggerText('目标 施放技能[天罡断岳] 未施放(停普攻)', noHoldCtx)
    assert.equal(holdDenied.ok, false)
    assert.match(holdDenied.error, /停普攻/)

    const wrongScope = parseSingleCombatTriggerText('敌方 剩余读条时间 <= 2秒', SAMPLE_CTX)
    assert.equal(wrongScope.ok, false)
    assert.match(wrongScope.error, /自身.*目标/)

    const badLine = parseCombatTriggersText('自身 生命百分比 <= 30%\n且 目标 施放技能[不存在功法] 正在施放', SAMPLE_CTX)
    assert.equal(badLine.ok, false)
    assert.match(badLine.error, /第 2 行/)
    assert.match(badLine.error, /不存在功法/)

    const negativeVal = parseSingleCombatTriggerText('目标 剩余读条时间 <= -1秒', SAMPLE_CTX)
    assert.equal(negativeVal.ok, false)
    assert.match(negativeVal.error, /不小于 0/)

    const tooMany = parseCombatTriggersText(
      '自身 生命百分比 <= 90%\n且 自身 生命百分比 <= 80%\n且 自身 生命百分比 <= 70%\n且 自身 生命百分比 <= 60%\n且 自身 生命百分比 <= 50%',
      SAMPLE_CTX,
    )
    assert.equal(tooMany.ok, false)
    assert.match(tooMany.error, /超过上限/)
  })

  it('规则总览正确按 AND/OR 优先级加括号且配装对比感知 logic 变化', () => {
    const a = { dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 30 }
    const bAnd = { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5 }
    const bOr = { ...bAnd, logic: 'or' }
    const cAnd = { dependency: 'self', condition: 'buff-stacks', comparator: 'equal', value: 0, buffId: 'status.shield' }

    const summary = describeCombatTriggerList([a, bOr, cAnd])
    assert.match(summary, /或/)
    assert.match(summary, /\(.*且.*\)/)
    assert.match(summary, /剩余读条时间/)

    assert.equal(areTriggerListsEqual([a, bAnd], [a, bOr]), false, '相同条件仅 logic 不同必须识别为未保存变更')
    assert.equal(areTriggerListsEqual([a, { ...bAnd, logic: 'and' }], [a, bAnd]), true, '缺省与显式 and 视为等价')
  })

  it('支持 debuff-count 与 debuff-stacks 的中英别名解析与无损往返', () => {
    const sample = [
      { dependency: 'self', condition: 'debuff-count', comparator: 'greater-than-equal', value: 1 },
      { dependency: 'target-enemy', condition: 'debuff-stacks', comparator: 'greater-than', value: 5, logic: 'or' },
    ]
    const formatted = formatCombatTriggersText(sample, SAMPLE_CTX)
    assert.match(formatted, /负面种类数 >= 1/)
    assert.match(formatted, /或 目标 负面总层数 > 5/)
    const parsed = parseCombatTriggersText(formatted, SAMPLE_CTX)
    assert.equal(parsed.ok, true)
    assert.deepEqual(parsed.triggers, sample)

    const enParsed = parseCombatTriggersText(
      'Self Debuff Types >= 2 types\nOR Target Debuff Stacks >= 8 stacks',
      SAMPLE_CTX,
    )
    assert.equal(enParsed.ok, true)
    assert.deepEqual(enParsed.triggers, [
      { dependency: 'self', condition: 'debuff-count', comparator: 'greater-than-equal', value: 2 },
      { dependency: 'target-enemy', condition: 'debuff-stacks', comparator: 'greater-than-equal', value: 8, logic: 'or' },
    ])
  })
})
