import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { roundGameNumber } from '../../gameNumber.ts'
import { buildGameDataCatalog } from './catalog.ts'
import {
  CombatEncounterState,
  CombatOutcome,
  CombatantState,
  CombatUnitStatsBook,
  syncDerivedBuffStacks,
} from './combatModels.ts'
import { CombatExpeditionPhase, resolveExpCapWithLinggen } from './simulationState.ts'
import {
  advanceCombatTo,
  applyCombatDamage,
  decideInitialActions,
  resolveConsumableHitpointRestore,
  resolveEffectiveHpRegen,
} from './combatEngine.ts'
import { evaluateTriggers } from './triggerEvaluator.ts'
import { CombatFactTracker, UnitChannel, resolveTriggerListWakeMask } from './triggerWake.ts'
import { createDefaultProfile, listCombatNodeIds, listDungeonEntries, runSimulation } from './simulatorRunner.ts'
import {
  BATTLE_LIFETIME_SECONDS,
  BuffEffectChannel,
  BuffIds,
  CombatDamageKind,
  CombatElement,
  CombatRespawnPolicy,
  abilityLevelForExp,
  createCombatantStats,
} from './rules.ts'
import {
  pendingActionDurationOf,
  secondsUntilUnixBoundary,
  syncConsumableResourcesToBattle,
} from './resourceBoundaries.ts'
import { advanceSimulationTo } from './simulationEngine.ts'
import {
  TICKS_PER_MILLISECOND,
  TICKS_PER_SECOND,
  addSecondsExactTicks,
  ticksFromUnixSeconds,
  ticksToUnixSeconds,
} from './math.ts'
import { ActionQueueStatus, combatBuffsFromCombatant, createSimPlayerRuntime } from './simulationState.ts'
import { createCombatSearchState } from './combatActionRules.ts'
import { validateMember } from './validator.ts'
import { useSimulatorStore } from '../simulatorStore.ts'

const {
  ROOT_LEVEL_CAP,
  getRootCumulativeExpForLevel,
  getAbilityCumulativeExpForLevel,
  getRootPointsForExp,
  calculateAbilityLevelAndProgress,
} = await import('../../combatConstants.ts')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/simulatorCatalog.json'), 'utf8'),
)
const parityCases = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/parityCases.json'), 'utf8'),
)

const catalog = buildGameDataCatalog(catalogJson)

test('顺位装备：预演读取角色顺位，固定生命按十二倍、百分比按原值强化，半步金丹禁穿', async () => {
  const { resolvePlayerAttributesFromState, restoreToState } = await import('./attributeResolver.ts')
  const { DEFAULT_EQUIPMENT_STAT_ORDER } = await import('../../equipmentStatOrder.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const order = [...DEFAULT_EQUIPMENT_STAT_ORDER]
  ;[order[0], order[7]] = [order[7], order[0]]
  const profile = { ...createDefaultProfile(live), realmLevel: 43, equipmentStatOrder: order,
    equipment: [{ itemId: 'equipment.jindan-01', enhancementLevel: 1 }] }
  const resolve = p => resolvePlayerAttributesFromState(restoreToState(p, 0, 'test', {}, live, 1000), live)
  const bare = resolve({ ...profile, equipment: [] })
  const stats = resolve(profile)
  assert.ok(Math.abs(stats.maxHitpoints - (bare.maxHitpoints + 48 * 24 * 1.05) * (1 + 1.04 * 1.05)) < 1e-8)
  assert.ok(Math.abs(stats.maxManapoints - (bare.maxManapoints + 7 * 1.05) * (1 + 0.005 * 1.05)) < 1e-8)
  assert.throws(() => validateMember({ ...profile, realmLevel: 42 }, 0, live), /装备所需境界/)
  assert.throws(() => validateMember({ ...profile, equipmentStatOrder: order.slice(1) }, 0, live), /炼化顺位无效/)
})

// 手工单位未指定攻方基数时 K=1（总纲 §7.7.1）。
function categoryResistanceDamage(rawDamage, resistance) {
  return rawDamage * (1 / (1 + resistance))
}

test('玩家双抗分来源缩放：境界和六维只翻固定值，装备目录已翻倍一次', async () => {
  const { resolveAttributesCore } = await import('./attributeResolver.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const currentCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const armorId = 'equipment.yulin-armor'
  const roots = {
    staminaExp: getRootCumulativeExpForLevel(10),
    meridiansExp: getRootCumulativeExpForLevel(20),
    attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0,
  }
  const linggen = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 }
  const stats = resolveAttributesCore(30, [armorId], [{ itemId: armorId, enhancementLevel: 0 }],
    [], null, roots, [], currentCatalog, null, null, null, linggen)

  assert.equal(currentCatalog.baseAttributes.at(30).armor, 68)
  assert.equal(currentCatalog.baseAttributes.at(30).mr, 56)
  assert.ok(Math.abs(stats.armor - ((136 + 20) * 1.10 + 24) * 1.52) < 1e-9)
  assert.ok(Math.abs(stats.magicResistance - ((112 + 40) * 1.20 + 8) * 1.12) < 1e-9)
  assert.equal(stats.damageAbsorptionPoints, 2)
})

test('装备固定回血随穿戴者中境界升档，装备目录保留基础值', async () => {
  const { resolveAttributesCore } = await import('./attributeResolver.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const id = 'equipment.shouya-pendant'
  const roots = { staminaExp: 0, meridiansExp: 0, attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0 }
  const linggen = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 }
  assert.equal(live.rawEquipments.get(id).flatStats.hitpointRegen, 3)
  for (const [level, expected] of [[1, 3], [6, 3], [7, 6], [9, 6], [18, 9], [19, 9],
    [22, 12], [25, 15], [28, 18], [30, 18], [31, 18], [34, 21], [127, 90]]) {
    const bare = resolveAttributesCore(level, [], [], [], null, roots, [], live, null, null, null, linggen)
    const geared = resolveAttributesCore(level, [id], [{ itemId: id, enhancementLevel: 0 }],
      [], null, roots, [], live, null, null, null, linggen)
    assert.ok(Math.abs(geared.hpRegen - bare.hpRegen - expected) < 1e-9, `Lv${level} 装备回血应为 ${expected}`)
    assert.equal(geared.mpRegen, bare.mpRegen)
  }
})

test('listCombatNodeIds 严格按可用讨伐行动过滤非战斗节点与无战斗节点地图', () => {
  const validNodes = listCombatNodeIds(catalog)
  assert.ok(validNodes.includes('node.yunxi-village'), '有效战斗节点应保留在清单内')
  assert.equal(
    validNodes.includes('node.tea-house'),
    false,
    '即使配有 encounterIds 的非讨伐节点（如望云茶肆）也不应出现在可用战斗节点中',
  )

  // 人造仅有遭遇池但未配置讨伐行动的孤立节点，确保不会被纳入
  const cloned = buildGameDataCatalog({
    ...catalogJson,
    maps: [
      ...(catalogJson.maps ?? []),
      {
        mapId: 'map.non_combat_only',
        name: '纯商贸地图',
        nodes: [
          {
            nodeId: 'node.pure-market',
            name: '纯坊市节点',
            encounterIds: ['encounter.twilight-pass'],
          },
        ],
      },
    ],
  })
  const clonedValid = listCombatNodeIds(cloned)
  assert.equal(clonedValid.includes('node.pure-market'), false, '无可用讨伐行动的地图节点应被彻底过滤')
})

test('runSimulation 返回纯净真实修为 lifetimeExperience，不受底蕴 3 倍燃烧增幅污染', () => {
  const baseRequest = structuredClone(parityCases.runCases[0].request)
  const noFoundationReq = structuredClone(baseRequest)
  noFoundationReq.members[0].foundation = 0
  const highFoundationReq = structuredClone(baseRequest)
  highFoundationReq.members[0].foundation = 1_000_000

  const noFoundationRes = runSimulation(noFoundationReq, catalog)
  const highFoundationRes = runSimulation(highFoundationReq, catalog)

  const m0 = noFoundationRes.members[0]
  const m1 = highFoundationRes.members[0]
  assert.ok(m0.lifetimeExperience > 0, '基线真实修为产出应大于 0')
  assert.ok(m1.experience > m0.experience, '带底蕴时面板 experience 含燃烧增幅，应高于无底蕴')
  assert.equal(
    m1.lifetimeExperience,
    m0.lifetimeExperience,
    '真实修为 lifetimeExperience 不得包含底蕴燃烧增幅',
  )
})

test('useSimulatorStore 支持配置与推演结果会话缓存，resetSession 可恢复初始态', () => {
  useSimulatorStore.getState().resetSession()
  const initState = useSimulatorStore.getState()
  assert.equal(initState.initialized, false)
  assert.equal(initState.activeTab, 'config')
  assert.equal(initState.profileSubTab, 'profile')
  assert.equal(initState.results, null)

  initState.setInitialized(true)
  initState.setActiveTab('results')
  initState.setProfileSubTab('attributes')
  initState.setSelectedNodeIds(['node.yunxi-village'])

  const cached = useSimulatorStore.getState()
  assert.equal(cached.initialized, true)
  assert.equal(cached.activeTab, 'results')
  assert.equal(cached.profileSubTab, 'attributes')
  assert.deepEqual(cached.selectedNodeIds, ['node.yunxi-village'])

  cached.resetSession()
  const reset = useSimulatorStore.getState()
  assert.equal(reset.initialized, false)
  assert.equal(reset.activeTab, 'config')
  assert.equal(reset.profileSubTab, 'profile')
  assert.deepEqual(reset.selectedNodeIds, [])
  assert.equal(reset.results, null)
})

test('getRootPointsForExp 与引擎 RealmProgressionCatalog.rootLevelFor 在 0..381 全点数范围严格一致', () => {
  assert.equal(ROOT_LEVEL_CAP, 381)
  assert.equal(getRootPointsForExp(-5), 0)
  assert.equal(getRootPointsForExp(Number.NaN), 0)
  for (let p = 0; p <= ROOT_LEVEL_CAP; p += 1) {
    const exp = getRootCumulativeExpForLevel(p)
    assert.equal(
      getRootPointsForExp(exp),
      p,
      `点数 ${p} 查表经验 ${exp} 反算点数应为 ${p}`,
    )
    assert.equal(
      catalog.realmProgression.rootLevelFor(exp),
      p,
      `点数 ${p} 经验 ${exp} 与引擎 rootLevelFor 必须一致`,
    )
    if (p < ROOT_LEVEL_CAP) {
      const nextExp = getRootCumulativeExpForLevel(p + 1)
      const midExp = exp + (nextExp - exp) * 0.5
      assert.equal(
        getRootPointsForExp(midExp),
        p,
        `段间小数经验 ${midExp} 反算点数应停留在当前点数 ${p}`,
      )
      assert.equal(catalog.realmProgression.rootLevelFor(midExp), p)
    }
  }
})

test('模拟器按个人灵根乘区取整最终瓶颈，产出仍用原表', () => {
  const effectiveLinggen = { metal: 1, wood: 1, water: 1, fire: 1, earth: 1 }
  assert.equal(resolveExpCapWithLinggen({ realmLevel: 18, heavenGateEntered: true, effectiveLinggen }, catalog), 1460000)
  assert.equal(catalog.realmProgression.expCapFor(18), 800000)
  assert.equal(catalog.realmProgression.techniqueLevelFor(1526732), 17)
  assert.equal(catalog.realmProgression.techniqueLevelFor(1526733), 18)
})

test('功法逐段取整：界面与模拟器在 1..127 全等级累计边界精确一致', () => {
  assert.equal(getAbilityCumulativeExpForLevel(31), 2701200)
  assert.equal(abilityLevelForExp(2700000), 30)
  assert.equal(calculateAbilityLevelAndProgress(-5).level, 1)
  assert.equal(calculateAbilityLevelAndProgress(Number.NaN).level, 1)
  assert.equal(abilityLevelForExp(-5), 1)
  assert.equal(abilityLevelForExp(Number.NaN), 1)

  let threshold = 0
  for (let level = 1; level <= 127; level += 1) {
    if (level > 1) {
      const cost = 100 * ((level - 1) ** 3 - (level - 2) ** 3)
      threshold += Number(cost.toPrecision(3))
    }
    assert.equal(getAbilityCumulativeExpForLevel(level), threshold)
    const info = calculateAbilityLevelAndProgress(threshold)
    assert.equal(info.level, level, `阈值 ${threshold} 处 calculateAbilityLevelAndProgress 等级应为 ${level}`)
    assert.equal(info.currentProgress, 0, `阈值 ${threshold} 处当前进度应严格为 0`)
    assert.equal(abilityLevelForExp(threshold), level, `阈值 ${threshold} 处 abilityLevelForExp 等级应为 ${level}`)

    if (level > 1) {
      const below = threshold - 1
      assert.equal(calculateAbilityLevelAndProgress(below).level, level - 1)
      assert.equal(abilityLevelForExp(below), level - 1)
    }
  }
  assert.equal(calculateAbilityLevelAndProgress(1e12).level, 127)
  assert.equal(abilityLevelForExp(1e12), 127)
})

test('combatStats 按五行维度完整守恒累计造成与承受伤害', () => {
  const spellCase = parityCases.runCases.find(c => c.name === 'solo_spell_dot_shield_2h')
  assert.ok(spellCase, '应存在 solo_spell_dot_shield_2h 黄金样本')
  const res = runSimulation(spellCase.request, catalog)
  const stats = res.members[0].combatStats
  assert.ok(stats.length > 0)

  let playerElementalSum = 0
  for (const row of stats) {
    const dealtTotal = row.damageDealtPhysical + row.damageDealtSpell + row.damageDealtTrue
    const dealtElem = row.damageDealtByElement
    const dealtElemSum = dealtElem.none + dealtElem.metal + dealtElem.wood + dealtElem.water + dealtElem.fire + dealtElem.earth
    assert.ok(
      Math.abs(dealtTotal - dealtElemSum) <= 1e-6,
      `${row.unitKey} 造成伤害五行合计(${dealtElemSum})应等于分类合计(${dealtTotal})`,
    )

    const takenTotal = row.damageTakenPhysical + row.damageTakenSpell + row.damageTakenTrue
    const takenElem = row.damageTakenByElement
    const takenElemSum = takenElem.none + takenElem.metal + takenElem.wood + takenElem.water + takenElem.fire + takenElem.earth
    assert.ok(
      Math.abs(takenTotal - takenElemSum) <= 1e-6,
      `${row.unitKey} 承受伤害五行合计(${takenElemSum})应等于分类合计(${takenTotal})`,
    )

    if (row.unitKey === 'player') {
      playerElementalSum = dealtElem.metal + dealtElem.wood + dealtElem.water + dealtElem.fire + dealtElem.earth
    }
  }
  assert.ok(playerElementalSum > 0, '火法燃魂样本应记录到非零的五行属性伤害')
})

test('消耗品条件求值（妖王/精英阶层、难度缩放百分比、战内 buff-stacks 不双计）与空集合唤醒严格对齐', () => {
  const emptyCaster = new CombatantState('player', {
    maxHitpoints: 100,
    maxManapoints: 100,
    attackPower: 10,
    spellAttack: 10,
    damageKind: 0,
    element: 0,
    physicalArmor: 0,
    spellResistance: 0,
    fixedDamageReduction: 0,
    accuracy: 1,
    evasion: 0,
    criticalChance: 0,
    criticalDamageBonusPoints: 50,
    criticalAvoidance: 0,
    breakValue: 0,
    parryValue: 0,
    attackIntervalSeconds: 2,
    hitpointRegen: 0,
    manapointRegen: 0,
    skillBonusPoints: 0,
    healingBonusPoints: 0,
    takenHealingBonusPoints: 0,
    attackSpeedPoints: 0,
    cooldownReductionPoints: 0,
    damageAbsorptionPoints: 0,
    actionSpeedPoints: 0,
    totalDamageBonusPoints: 0,
    physicalDamageBonusPoints: 0,
    spellDamageBonusPoints: 0,
    metalDamageBonusPoints: 0,
    woodDamageBonusPoints: 0,
    waterDamageBonusPoints: 0,
    fireDamageBonusPoints: 0,
    earthDamageBonusPoints: 0,
    metalDamageReductionPoints: 0,
    woodDamageReductionPoints: 0,
    waterDamageReductionPoints: 0,
    fireDamageReductionPoints: 0,
    earthDamageReductionPoints: 0,
    lifestealPoints: 0,
    reflectPoints: 0,
    threatOnAttackPoints: 0,
    threatOnTakenPoints: 0,
    traits: null,
    traitLevels: null,
  })
  assert.equal(
    evaluateTriggers(
      [{ dependency: 'enemies', condition: 'total-hp-percentage', comparator: 'less-than-equal', value: 50 }],
      emptyCaster,
      null,
      [emptyCaster],
      [],
      0,
    ),
    false,
    '空敌方集合时 total-hp-percentage 不得误判为 0 <= 50',
  )
  const wakeMask = resolveTriggerListWakeMask(
    [{ dependency: 'enemies', condition: 'total-hp-percentage', comparator: 'less-than-equal', value: 50 }],
    false,
  )
  assert.equal(
    (wakeMask.enemySide & UnitChannel.Alive) !== 0,
    true,
    'total-hp-percentage 唤醒掩码必须包含 UnitChannel.Alive',
  )

  const baseReq = parityCases.runCases.find(c => c.name === 'solo_spell_dot_shield_2h')?.request
  assert.ok(baseReq, '应存在基准模拟请求模板')

  const makeBossCatalog = (rank) => {
    const cloned = structuredClone(catalogJson)
    const templateKey = Object.keys(cloned.monsters)[0]
    assert.ok(templateKey)
    cloned.monsters['enemy.test-rank'] = {
      ...structuredClone(cloned.monsters[templateKey]),
      id: 'enemy.test-rank',
      name: '测试阶层妖兽',
      rank,
      budgetCost: 1,
      weights: { hp: 200, mp: 1, ad: 0.01, ap: 0.01, armor: 0, mr: 0 },
      attackIntervalMilliseconds: 5000,
      skills: [],
      dropTable: [],
    }
    const combatAction = cloned.combatActions.find(
      a => Array.isArray(a.availableNodeIds) && a.availableNodeIds.includes(baseReq.nodeId),
    )
    assert.ok(combatAction)
    const enc = cloned.encounters.find(e => e.id === combatAction.combatEncounterId)
    assert.ok(enc)
    enc.minBudget = 1
    enc.maxBudget = 1
    enc.maxTotalStrength = 1
    enc.searchMilliseconds = 1000
    enc.randomSpawns = [{ enemyId: 'enemy.test-rank', weight: 1, strength: 1 }]
    enc.eliteEnemyIds = []
    enc.bossEnemyIds = []
    enc.battlesPerBoss = 0
    return buildGameDataCatalog(cloned)
  }

  const runWithTriggers = (simCatalog, consumableTriggers, difficulty = 0) => {
    const baseMember = structuredClone(baseReq.members[0])
    baseMember.buffs = []
    baseMember.combatBuffCarry = []
    baseMember.hitpoints = 99999
    baseMember.manapoints = 99999
    baseMember.combatAutoUseSlots = [
      {
        actionType: 'combat',
        slotIndex: 0,
        itemId: 'item.zhixue-powder',
        quantity: 1,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'potion',
      },
      {
        actionType: 'combat',
        slotIndex: 0,
        itemId: 'item.leiji-talisman',
        quantity: 1,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'general',
      },
    ]
    baseMember.consumableTriggers = consumableTriggers
    baseMember.assets = [
      { itemId: 'item.zhixue-powder', variant: '', quantity: 5 },
      { itemId: 'item.leiji-talisman', variant: '', quantity: 5 },
    ]
    const req = {
      ...structuredClone(baseReq),
      difficulty,
      durationSeconds: 3,
      members: [baseMember],
    }
    const res = runSimulation(req, simCatalog)
    const leijiDelta = res.members[0].assetDeltas.find(d => d.itemId === 'item.leiji-talisman')?.quantity ?? 0
    return Math.abs(leijiDelta)
  }

  const bossCatalog = makeBossCatalog('boss')
  const minionCatalog = makeBossCatalog('minion')

  assert.equal(
    runWithTriggers(bossCatalog, {
      'item.zhixue-powder': [{ dependency: 'self', condition: 'buff-stacks', buffId: 'buff.zhixue', comparator: 'equal', value: 0 }],
      'item.leiji-talisman': [
        { dependency: 'target-enemy', condition: 'is-boss', comparator: 'is-active', value: 1 },
        { dependency: 'enemies', condition: 'has-boss', comparator: 'is-active', value: 1 },
        { dependency: 'target-enemy', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 100 },
        { dependency: 'self', condition: 'buff-stacks', buffId: 'buff.zhixue', comparator: 'equal', value: 1 },
      ],
    }, 2),
    1,
    'Boss + 难度2 + 止血散1层buff 组合条件应全部精确命中并激发雷击符',
  )

  assert.equal(
    runWithTriggers(minionCatalog, {
      'item.leiji-talisman': [{ dependency: 'target-enemy', condition: 'is-boss', comparator: 'is-active', value: 1 }],
    }, 0),
    0,
    '普通怪遭遇下 target-enemy is-boss 不得触发雷击符',
  )
})

test('切片2&3同源回归：复活策略枚举、highest-hp按百分比筛选、零层蓄意校验、普攻攻速Buff与常驻Buff唤醒', () => {
  assert.equal(CombatRespawnPolicy.Immediate, 0, 'Immediate 必须与服务端 0 对齐')
  assert.equal(CombatRespawnPolicy.WaitAll, 1, 'WaitAll 必须与服务端 1 对齐')

  const makeStats = (maxHitpoints) =>
    createCombatantStats(maxHitpoints, 10, 0, 2, 1, 0, 0, {
      maxManapoints: 100,
      spellAttack: 10,
    })

  // 1. highest-hp 按百分比而非绝对生命筛选（200/1000 = 20% < 90/100 = 90%）
  const allyLowRatio = new CombatantState('player', makeStats(1000), [])
  allyLowRatio.hitpoints = 200
  const allyHighRatio = new CombatantState('ally:1', makeStats(100), [])
  allyHighRatio.hitpoints = 90
  const enemyLowRatio = new CombatantState('enemy:0', makeStats(1000), [])
  enemyLowRatio.hitpoints = 200
  const enemyHighRatio = new CombatantState('enemy:1', makeStats(100), [])
  enemyHighRatio.hitpoints = 90

  assert.equal(
    evaluateTriggers(
      [{ dependency: 'ally-highest-hp', condition: 'current-hp-percentage', comparator: 'greater-than', value: 80 }],
      allyLowRatio,
      enemyLowRatio,
      [allyLowRatio, allyHighRatio],
      [enemyLowRatio, enemyHighRatio],
      0,
    ),
    true,
    'ally-highest-hp 应选出血量比例最高的盟友（90%），而非绝对血量更高的 20% 单位',
  )
  assert.equal(
    evaluateTriggers(
      [{ dependency: 'enemy-highest-hp', condition: 'current-hp-percentage', comparator: 'greater-than', value: 80 }],
      allyLowRatio,
      enemyLowRatio,
      [allyLowRatio, allyHighRatio],
      [enemyLowRatio, enemyHighRatio],
      0,
    ),
    true,
    'enemy-highest-hp 应选出血量比例最高的敌方（90%），而非绝对血量更高的 20% 单位',
  )

  // 2. pendingActionDurationOf 计入战内攻击速度加成
  assert.equal(pendingActionDurationOf(allyLowRatio), 2)
  allyLowRatio.addBuff({
    buffId: 'buff.attack-speed-test',
    expiresAtSeconds: 10,
    stacks: 1,
    name: '疾风测试',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.AttackSpeedPoints, value: 100 }],
    statRatios: null,
    sourceUnitId: null,
  })
  assert.equal(pendingActionDurationOf(allyLowRatio), 1, '+100 战内攻速加成应将 2s 普攻间隔压半为 1s')

  // 3. 常驻 Buff（BATTLE_LIFETIME_SECONDS）不得吞没有限时长 Buff 的刷新唤醒
  const permBuff = {
    buffId: 'buff.perm-test',
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: 1,
    name: '常驻测试',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [],
    statRatios: null,
    sourceUnitId: null,
  }
  const finiteBuff = {
    buffId: 'buff.finite-test',
    expiresAtSeconds: 10,
    stacks: 1,
    name: '有限测试',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [],
    statRatios: null,
    sourceUnitId: null,
  }
  const encounter = CombatEncounterState.create('encounter.test', 1n, { stats: makeStats(100), skills: [] }, [])
  encounter.player.addBuff(permBuff)
  encounter.player.addBuff(finiteBuff)
  const tracker = new CombatFactTracker(encounter)
  tracker.advance(encounter)
  encounter.player.replaceBuffs([permBuff, { ...finiteBuff, expiresAtSeconds: 15 }])
  const delta = tracker.advance(encounter)
  assert.equal((delta.allyUnion & UnitChannel.Buff) !== 0, true, '常驻 Buff 存在时有限 Buff 续期仍必须触发 UnitChannel.Buff')

  // 4. combatBuffCarry 允许 0 层携带（如满血蓄意导出预演）
  const memberWithZeroStackCarry = structuredClone(parityCases.runCases[0].request.members[0])
  memberWithZeroStackCarry.combatBuffCarry = [
    {
      buffId: 'buff.test-xuyi',
      remainingSeconds: 6,
      stacks: 0,
      name: '蓄意',
      missingHitpointsPerStack: 0,
    },
  ]
  assert.doesNotThrow(
    () => validateMember(memberWithZeroStackCarry, 0, catalog),
    'validateMember 应允许 stacks === 0 的合法战内增益携带项',
  )
})

test('移形位移体系、剑与心特质与三新技能模拟行为正确', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const yueqian = liveCatalog.abilities.get('ability.yueqian')
  const zhanyu = liveCatalog.abilities.get('ability.zhanyu')
  const huoyan = liveCatalog.abilities.get('ability.huoyan-fengbao')
  assert.ok(yueqian && zhanyu && huoyan, 'simulatorCatalog.json 应包含跃迁、斩玉与火焰风暴')

  const makeUnitStats = (overrides = {}) =>
    createCombatantStats(
      overrides.maxHitpoints ?? 5000,
      overrides.attackPower ?? 100,
      overrides.defense ?? 0,
      overrides.attackIntervalSeconds ?? 100,
      overrides.accuracy ?? 1000,
      overrides.evasion ?? 10,
      CombatDamageKind.Physical,
      {
        maxManapoints: 5000,
        spellAttack: 100,
        ...overrides,
      },
    )

  // 1. 跃迁付与全体友方 5s「移形」（2× 闪避），斩玉切态为「踏云」打全体敌方并消耗 1 层「移形」
  const teamEncounter = CombatEncounterState.createAllied(
    'sim-yixing',
    7n,
    [
      {
        stats: makeUnitStats({ evasion: 10, attackIntervalSeconds: 1.6 }),
        skills: [
          {
            ability: zhanyu,
            abilityId: 'ability.zhanyu',
            level: 1,
            triggers: [{ dependency: 'self', condition: 'buff-stacks', comparator: 'greater-than-equal', value: 1, buffId: 'buff.yixing' }],
          },
        ],
      },
      {
        stats: makeUnitStats({ evasion: 15 }),
        skills: [{ ability: yueqian, abilityId: 'ability.yueqian', level: 1, triggers: [] }],
      },
    ],
    0,
    [
      { stats: makeUnitStats({ maxHitpoints: 20000 }), skills: [] },
      { stats: makeUnitStats({ maxHitpoints: 20000 }), skills: [] },
    ],
  )
  decideInitialActions(teamEncounter)
  advanceCombatTo(teamEncounter, 3.0)
  assert.equal(teamEncounter.player.buffStacks('buff.yixing'), 3)
  assert.equal(teamEncounter.player.buffStacks('buff.xingjin-sulv'), 20)
  assert.equal(teamEncounter.player.effectiveStats.evasion, 20)
  assert.equal(teamEncounter.player.effectiveStats.actionSpeedPoints, 20)
  assert.equal(teamEncounter.playerAllies[1].effectiveStats.evasion, 30)
  assert.equal(teamEncounter.playerAllies[1].effectiveStats.actionSpeedPoints, 20)

  const morphRes = advanceCombatTo(teamEncounter, 3.8)
  const tayunEvents = morphRes.events.filter(e => e.abilityId === 'ability.zhanyu')
  assert.equal(tayunEvents.length, 2, '拥有移形时斩玉应切换为踏云命中 2 名敌人')
  assert.ok(tayunEvents.every(e => e.abilityNameOverride === '踏云'))
  assert.equal(teamEncounter.player.buffStacks('buff.yixing'), 2, '踏云只应消耗 1 层移形')

  // 1b. 行进速率走固定层数成长：最终总层数向上取整，移形固定次数豁免成长
  for (const [level, expectedSpeedStacks] of [[1, 20], [2, 21], [3, 21], [4, 22], [5, 22]]) {
    const growthEncounter = CombatEncounterState.createAllied(
      'sim-yueqian-growth',
      7n,
      [
        {
          stats: makeUnitStats({ evasion: 15 }),
          skills: [{ ability: yueqian, abilityId: 'ability.yueqian', level, triggers: [] }],
        },
      ],
      0,
      [{ stats: makeUnitStats({ maxHitpoints: 20000 }), skills: [] }],
    )
    decideInitialActions(growthEncounter)
    advanceCombatTo(growthEncounter, 3.0)
    assert.equal(growthEncounter.player.buffStacks('buff.yixing'), 3, `Lv${level} 移形应固定 3 层`)
    assert.equal(
      growthEncounter.player.buffStacks('buff.xingjin-sulv'),
      expectedSpeedStacks,
      `Lv${level} 行进速率总层数应向上取整为 ${expectedSpeedStacks}`,
    )
    assert.equal(growthEncounter.player.effectiveStats.actionSpeedPoints, expectedSpeedStacks)
  }

  // 2. 普攻不消耗移形
  const basicOnly = CombatEncounterState.create(
    'sim-basic-no-consume',
    1n,
    { stats: makeUnitStats({ attackIntervalSeconds: 1.0 }), skills: [] },
    [{ stats: makeUnitStats({ maxHitpoints: 20000 }), skills: [] }],
  )
  basicOnly.player.setBuff({
    buffId: 'buff.yixing',
    expiresAtSeconds: 10,
    stacks: 2,
    name: '移形',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.EvasionPostRatio, value: 1.0 }],
    statRatios: null,
    sourceUnitId: 'player',
  })
  decideInitialActions(basicOnly)
  advanceCombatTo(basicOnly, 1.5)
  assert.equal(basicOnly.player.buffStacks('buff.yixing'), 2, '普通攻击不应消耗移形层数')

  // 3. 剑与心 + 移形：无视高仇恨随机选主目标（含群体 + 蓄意真伤）
  const jianyuxinTargets = new Set()
  for (let s = 1n; s <= 25n; s++) {
    const enc = CombatEncounterState.create(
      'sim-jianyuxin',
      s,
      {
        stats: makeUnitStats({ maxHitpoints: 100, traits: ['trait.jianyuxin', 'trait.xuyi'] }),
        skills: [{ ability: huoyan, abilityId: 'ability.huoyan-fengbao', level: 1, triggers: [] }],
      },
      [
        { stats: makeUnitStats({ maxHitpoints: 10000 }), skills: [] },
        { stats: makeUnitStats({ maxHitpoints: 10000 }), skills: [] },
        { stats: makeUnitStats({ maxHitpoints: 10000 }), skills: [] },
      ],
    )
    enc.enemies[0].threat = 0
    enc.enemies[1].threat = 1_000_000
    enc.enemies[2].threat = 0
    enc.player.setBuff({
      buffId: 'buff.yixing',
      expiresAtSeconds: 10,
      stacks: 1,
      name: '移形',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.EvasionPostRatio, value: 1.0 }],
      statRatios: null,
      sourceUnitId: 'player',
    })
    enc.player.setBuff({
      buffId: 'buff.xuyi',
      expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      stacks: 200,
      name: '蓄意',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [],
      statRatios: null,
      sourceUnitId: null,
    })
    decideInitialActions(enc)
    const r = advanceCombatTo(enc, 3.1)
    const trueBurst = r.events.find(e => e.abilityId === 'trait.xuyi' && e.damageKind === 2)
    assert.ok(trueBurst)
    jianyuxinTargets.add(trueBurst.targetId)
  }
  assert.ok(jianyuxinTargets.has('enemy:0') && jianyuxinTargets.has('enemy:2'), '剑与心在移形下应无视高仇恨随机选取主目标')

  // 4. 火焰风暴按公式叠加燃魂并与特质燃魂同池累加
  const fireEnc = CombatEncounterState.create(
    'sim-huoyan',
    5n,
    {
      stats: makeUnitStats({ skillBonusPoints: 50, traits: ['trait.ranhun'] }),
      skills: [{ ability: huoyan, abilityId: 'ability.huoyan-fengbao', level: 2, triggers: [] }],
    },
    [{ stats: makeUnitStats({ maxHitpoints: 20000 }), skills: [] }],
  )
  decideInitialActions(fireEnc)
  advanceCombatTo(fireEnc, 3.1)
  // 技能附加 35 层，零法抗目标承受 204 点直伤，特质再叠 4 层。
  assert.equal(fireEnc.enemies[0].buffStacks('buff.ranhun'), 39)
  const tickRes = advanceCombatTo(fireEnc, 4.1)
  const dot = tickRes.events.find(e => e.abilityId === 'trait.ranhun')
  assert.ok(dot && Math.abs(dot.damage - categoryResistanceDamage(39, 0)) <= 1e-6)
})

test('火神特质：全伤害转火（不改物理/术法/真伤类别）、等级缩放、衍生阵盘与符箓均按火属性结算', async () => {
  const rules = await import('./rules.ts')
  const { CombatUnitStatsBook } = await import('./combatModels.ts')

  assert.equal(rules.TraitIds.Huoshen, 'trait.huoshen')
  assert.equal(rules.ALL_TRAITS.size, 71)
  const huoshenDef = rules.ALL_TRAITS.get('trait.huoshen')
  assert.ok(huoshenDef && huoshenDef.quality === 5 && huoshenDef.cost === 12)

  // 1. 等级成长：10 点火属性增伤按 1 + 0.05 * (Lv - 1) 缩放
  for (const [level, expected] of [[1, 10], [2, 10.5], [3, 11]]) {
    const ratios = new Map()
    const points = new Map()
    rules.accumulateTraitModifiers(['trait.huoshen'], { 'trait.huoshen': level }, ratios, points)
    assert.equal(ratios.size, 0)
    assert.ok(Math.abs((points.get('fireDamageBonusPoints') ?? 0) - expected) <= 1e-12)
  }

  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const palmLightning = liveCatalog.abilities.get('ability.palm-lightning')
  assert.ok(palmLightning, 'simulatorCatalog.json 应包含 ability.palm-lightning')

  // 2. 普攻(物理/无属性) -> Physical + Fire；木法掌心雷(术法/木) -> Spell + Fire，均按火统计并触发燃魂
  const basicStats = createCombatantStats(5000, 100, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical, {
    fireDamageBonusPoints: 10,
    traits: ['trait.huoshen', 'trait.ranhun'],
  })
  const enemyArmoredFire = createCombatantStats(10_000, 10, 100, 100, 0, 0, CombatDamageKind.Physical, {
    magicResistance: 0,
    fireDamageReductionPoints: 100,
  })
  const basicEnc = CombatEncounterState.create(
    'sim-huoshen-basic',
    1n,
    { stats: basicStats, skills: [] },
    [{ stats: enemyArmoredFire, skills: [] }],
  )
  basicEnc.statsBook = new CombatUnitStatsBook()
  decideInitialActions(basicEnc)
  const basicHit = advanceCombatTo(basicEnc, 1.1).events[0]
  const expectedBasic = categoryResistanceDamage(100, 100) * 1.1 / 2
  assert.equal(basicHit.damageKind, CombatDamageKind.Physical)
  assert.ok(Math.abs(basicHit.damage - expectedBasic) <= 1e-8)
  assert.equal(basicEnc.enemies[0].buffStacks('buff.ranhun'), 1)
  const basicBookPlayer = basicEnc.statsBook.entries.find(e => e.unitKey === 'player')
  assert.ok(basicBookPlayer)
  assert.ok(Math.abs(basicBookPlayer.damageDealtByElement.fire - expectedBasic) <= 1e-8)
  assert.equal(basicBookPlayer.damageDealtByElement.none, 0)

  const spellStats = createCombatantStats(5000, 10, 0, 100, 1_000_000, 0, CombatDamageKind.Physical, {
    spellAttack: 100,
    maxManapoints: 500,
    fireDamageBonusPoints: 10,
    traits: ['trait.huoshen', 'trait.ranhun'],
  })
  const spellEnemy = createCombatantStats(10_000, 10, 0, 100, 0, 0, CombatDamageKind.Physical, {
    magicResistance: 100,
    fireDamageReductionPoints: 0,
  })
  const spellEnc = CombatEncounterState.create(
    'sim-huoshen-spell',
    2n,
    { stats: spellStats, skills: [{ ability: palmLightning, abilityId: 'ability.palm-lightning', level: 1, triggers: [] }] },
    [{ stats: spellEnemy, skills: [] }],
  )
  spellEnc.statsBook = new CombatUnitStatsBook()
  decideInitialActions(spellEnc)
  const spellHit = advanceCombatTo(spellEnc, 2.1).events[0]
  const expectedSpell = categoryResistanceDamage(110, 100) * 1.1
  assert.equal(spellHit.damageKind, CombatDamageKind.Spell)
  assert.ok(Math.abs(spellHit.damage - expectedSpell) <= 1e-8)
  assert.equal(spellEnc.enemies[0].buffStacks('buff.ranhun'), 1)
  const spellBookPlayer = spellEnc.statsBook.entries.find(e => e.unitKey === 'player')
  assert.ok(spellBookPlayer)
  assert.ok(Math.abs(spellBookPlayer.damageDealtByElement.fire - expectedSpell) <= 1e-8)
  assert.equal(spellBookPlayer.damageDealtByElement.wood, 0)

  // 3. 阵盘受击反击（天雷原木法、血煞原无属性物理）均转火、吃火增伤、计入火统计并联动燃魂
  const diskEnc = CombatEncounterState.create(
    'sim-huoshen-disk',
    1n,
    {
      stats: createCombatantStats(2000, 50, 0, 0.5, 1_000_000, 0, CombatDamageKind.Physical, {
        spellAttack: 100,
        maxManapoints: 200,
        fireDamageBonusPoints: 10,
        traits: ['trait.huoshen', 'trait.ranhun'],
      }),
      skills: [],
    },
    [{
      stats: createCombatantStats(1_000_000, 10, 0, 100, 0, 0, CombatDamageKind.Physical, { magicResistance: 0 }),
      skills: [],
    }],
  )
  diskEnc.statsBook = new CombatUnitStatsBook()
  diskEnc.player.manapoints = 200
  const permBuff = (buffId) => ({
    buffId,
    expiresAtSeconds: 300,
    stacks: 1,
    name: buffId,
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: [],
    statRatios: null,
    sourceUnitId: null,
  })
  diskEnc.player.addBuff(permBuff('formation.tianlei'))
  diskEnc.player.addBuff(permBuff('formation.xuesha'))
  decideInitialActions(diskEnc)
  const diskRes = advanceCombatTo(diskEnc, 30)
  const tianleiHit = diskRes.events.find(e => e.abilityId === 'item.tianlei-formation-disk')
  const xueshaHit = diskRes.events.find(e => e.abilityId === 'item.xuesha-formation-disk')
  const diskRanhun = diskEnc.enemies[0].buffStacks('buff.ranhun')
  const diskBookRow = diskEnc.statsBook.entries.find(e => e.unitKey === 'player')
  assert.ok(tianleiHit && xueshaHit, '30 秒高频受击应触发天雷与血煞阵盘')
  assert.equal(tianleiHit.damageKind, CombatDamageKind.Spell)
  assert.ok(Math.abs(tianleiHit.damage - categoryResistanceDamage(60, 0) * 1.1) <= 1e-8)
  assert.equal(xueshaHit.damageKind, CombatDamageKind.Physical)
  assert.ok(Math.abs(xueshaHit.damage - categoryResistanceDamage(200, 0) * 1.1) <= 1e-8)
  assert.ok(diskBookRow)
  assert.equal(diskBookRow.damageDealtByElement.wood, 0)
  assert.equal(diskBookRow.damageDealtByElement.none, 0)
  const allDiskPlayerDmg = diskRes.events
    .filter(e => e.attackerId === 'player')
    .reduce((sum, e) => sum + e.damage, 0)
  assert.ok(Math.abs(diskBookRow.damageDealtByElement.fire - allDiskPlayerDmg) <= 1e-8)
  assert.ok(diskRanhun > 0)

  // 4. 蓄意爆发：主目标真伤（200，对齐后端 CombatTraitReactions 保持无属性真伤），副目标物理溅射转为火系物理并受火增减伤
  const xuyiEnemyStats = createCombatantStats(10_000, 10, 0, 100, 0, 0, CombatDamageKind.Physical, {
    magicResistance: 0,
    fireDamageReductionPoints: 100,
  })
  const xuyiEnc = CombatEncounterState.create(
    'sim-huoshen-xuyi',
    3n,
    {
      stats: createCombatantStats(100, 10, 0, 0.5, 1_000_000, 0, CombatDamageKind.Physical, {
        fireDamageBonusPoints: 10,
        traits: ['trait.huoshen', 'trait.xuyi'],
      }),
      skills: [],
    },
    [{ stats: xuyiEnemyStats, skills: [] }, { stats: xuyiEnemyStats, skills: [] }],
  )
  xuyiEnc.statsBook = new CombatUnitStatsBook()
  xuyiEnc.player.setBuff({
    buffId: 'buff.xuyi',
    expiresAtSeconds: Number.MAX_VALUE,
    stacks: 200,
    name: '蓄意',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [],
    statRatios: null,
    sourceUnitId: null,
  })
  decideInitialActions(xuyiEnc)
  const xuyiEvents = advanceCombatTo(xuyiEnc, 0.6).events.filter(e => e.abilityId === 'trait.xuyi')
  const primaryBurst = xuyiEvents.find(e => e.damageKind === CombatDamageKind.True)
  const splashBurst = xuyiEvents.find(e => e.damageKind === CombatDamageKind.Physical)
  assert.ok(primaryBurst && splashBurst)
  assert.equal(primaryBurst.targetId, 'enemy:0')
  assert.equal(primaryBurst.damage, 200)
  assert.equal(splashBurst.targetId, 'enemy:1')
  assert.ok(Math.abs(splashBurst.damage - (categoryResistanceDamage(200, 0) * 1.1) / 2) <= 1e-8)
  const xuyiBook = xuyiEnc.statsBook.entries.find(e => e.unitKey === 'player')
  assert.ok(xuyiBook)
  assert.equal(xuyiBook.damageDealtByElement.none, primaryBurst.damage)
  assert.ok(xuyiBook.damageDealtByElement.fire >= splashBurst.damage)

  // 5. 端到端单人与组队消耗品（雷击符原 wood -> fire，不留 wood/none 伤害）
  const soloTemplate = parityCases.runCases.find(c => c.mode === 'solo' || c.request.members.length === 1)
  assert.ok(soloTemplate)
  const huoshenSoloReq = structuredClone(soloTemplate.request)
  const m0 = huoshenSoloReq.members[0]
  m0.traitIds = ['trait.huoshen', 'trait.ranhun']
  m0.traitLevels = { 'trait.huoshen': 2, 'trait.ranhun': 1 }
  m0.traitUnlockedIds = ['trait.huoshen', 'trait.ranhun']
  m0.activeSkills = []
  m0.consumableSlots = [{ itemId: 'item.leiji-talisman', actionType: 'combat', slotGroup: 'general', slotIndex: 0 }]
  m0.assets = [...(m0.assets ?? []), { itemId: 'item.leiji-talisman', variant: '', quantity: 5 }]
  huoshenSoloReq.environment.gameDataFingerprint = liveCatalog.fingerprint
  m0.gameDataFingerprint = liveCatalog.fingerprint
  huoshenSoloReq.durationSeconds = 90
  const soloRes = runSimulation(huoshenSoloReq, liveCatalog)
  const soloPlayerStat = soloRes.members[0].combatStats.find(r => r.unitKey === 'player')
  assert.ok(soloPlayerStat)
  assert.equal(soloPlayerStat.damageDealtByElement.wood, 0, '持有火神后雷击符不应留下木系伤害统计')
  assert.equal(soloPlayerStat.damageDealtByElement.none, 0, '持有火神后普攻不应留下无属性伤害统计')
  assert.ok(soloPlayerStat.damageDealtByElement.fire > 0)
  assert.ok(soloPlayerStat.damageDealtSpell > 0, '雷击符转火后仍应计入术法输出')
})

test('雾梦泽 20 级五技能在 TS 模拟器中与服务端语义 1:1 一致（天雷破/灼心/瞬闪/山鬼谣/破军）', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)

  const tianleiPo = liveCatalog.abilities.get('ability.tianlei-po')
  const zhuoxin = liveCatalog.abilities.get('ability.zhuoxin')
  const shunshan = liveCatalog.abilities.get('ability.shunshan')
  const shanguiYao = liveCatalog.abilities.get('ability.shangui-yao')
  const pojun = liveCatalog.abilities.get('ability.pojun')
  assert.ok(tianleiPo && zhuoxin && shunshan && shanguiYao && pojun)

  // 1. 天雷破：至多 2 名目标受 5s 麻痹（闪避/化解 ×0.8，行动速度 -10，不吃成长）
  const spellBase = createCombatantStats(2000, 10, 100, 100, 1_000_000, 0, CombatDamageKind.Spell, {
    maxManapoints: 5000,
    accuracy: 1_000_000,
    spellAttack: 100,
  })
  const mabiTarget = createCombatantStats(10_000, 10, 0, 100, 0, 50, CombatDamageKind.Physical, {
    parryResolve: 50,
  })
  const tianleiEnc = CombatEncounterState.create(
    'sim-tianlei-po',
    11n,
    { stats: spellBase, skills: [{ ability: tianleiPo, abilityId: 'ability.tianlei-po', level: 5, triggers: [] }] },
    [{ stats: mabiTarget, skills: [] }, { stats: mabiTarget, skills: [] }, { stats: mabiTarget, skills: [] }],
  )
  decideInitialActions(tianleiEnc)
  const tianleiRes = advanceCombatTo(tianleiEnc, 2.1)
  assert.equal(tianleiRes.events.length, 2)
  const paralysed = tianleiEnc.enemies.filter(e => e.buffStacks('buff.mabi') > 0)
  assert.equal(paralysed.length, 2)
  for (const foe of paralysed) {
    assert.ok(Math.abs(foe.effectiveStats.evasion - 50 / 1.2) <= 1e-9)
    assert.ok(Math.abs(foe.effectiveStats.parryResolve - 50 / 1.2) <= 1e-9)
    assert.ok(Math.abs(foe.effectiveStats.actionSpeedPoints - (-10)) <= 1e-9)
  }

  // 2. 灼心：零直伤，叠加 50% AP + 10 层燃烧
  const zhuoxinCaster = { ...spellBase, fixedSpellDamageBonus: 999, fixedDamageBonus: 999 }
  const zhuoxinEnc = CombatEncounterState.create(
    'sim-zhuoxin',
    12n,
    { stats: zhuoxinCaster, skills: [{ ability: zhuoxin, abilityId: 'ability.zhuoxin', level: 1, triggers: [] }] },
    [{ stats: createCombatantStats(10_000, 10, 0, 100, 0, 0, CombatDamageKind.Physical), skills: [] }],
  )
  decideInitialActions(zhuoxinEnc)
  const zhuoxinHit = advanceCombatTo(zhuoxinEnc, 2.1).events[0]
  assert.equal(zhuoxinHit.hit, true)
  assert.equal(zhuoxinHit.damage, 0)
  assert.equal(zhuoxinEnc.enemies[0].hitpoints, 10_000)
  assert.equal(zhuoxinEnc.enemies[0].buffStacks('buff.ranhun'), 60)

  // 3. 瞬闪：先导移形击杀刷新 CD 且不重施，二连杀后正常入 CD 并重获移形
  const swordBase = createCombatantStats(2000, 100, 0, 100, 1_000_000, 0, CombatDamageKind.Physical, {
    maxManapoints: 5000,
    accuracy: 1_000_000,
  })
  const fragile = createCombatantStats(150, 10, 0, 100, 0, 0, CombatDamageKind.Physical)
  const tank = createCombatantStats(10_000, 10, 0, 100, 0, 0, CombatDamageKind.Physical)
  const shunEnc = CombatEncounterState.create(
    'sim-shunshan-reset',
    14n,
    { stats: swordBase, skills: [{ ability: shunshan, abilityId: 'ability.shunshan', level: 1, triggers: [] }] },
    [{ stats: fragile, skills: [] }, { stats: fragile, skills: [] }, { stats: tank, skills: [] }],
  )
  shunEnc.enemies[0].threat = 1000
  shunEnc.enemies[1].threat = 1000
  shunEnc.enemies[2].threat = 0
  shunEnc.player.addBuff({
    buffId: 'buff.yixing',
    expiresAtSeconds: 5.0,
    stacks: 1,
    name: '移形',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: 15, value: 1 }],
    statRatios: null,
    sourceUnitId: 'player',
  })
  decideInitialActions(shunEnc)
  advanceCombatTo(shunEnc, 0.6)
  assert.equal(shunEnc.enemies.filter(e => !e.isAlive).length, 1)
  assert.equal(shunEnc.player.buffStacks('buff.yixing'), 0)
  assert.equal(shunEnc.player.pendingSkillIndex, 0)

  advanceCombatTo(shunEnc, 1.1)
  assert.equal(shunEnc.enemies.filter(e => !e.isAlive).length, 2)
  assert.equal(shunEnc.player.buffStacks('buff.yixing'), 1)
  assert.ok((shunEnc.player.skillCooldownUntil?.[0] ?? 0) > 20)

  // 4. 山鬼谣：全体友方获得 5 + 12% AP = 17 层甘露
  const shanguiEnc = CombatEncounterState.createAllied(
    'sim-shangui-yao',
    15n,
    [
      { stats: spellBase, skills: [{ ability: shanguiYao, abilityId: 'ability.shangui-yao', level: 1, triggers: [] }] },
      { stats: spellBase, skills: [] },
    ],
    0,
    [{ stats: tank, skills: [] }],
  )
  shanguiEnc.playerAllies[1].hitpoints = 1000
  decideInitialActions(shanguiEnc)
  advanceCombatTo(shanguiEnc, 3.1)
  for (const ally of shanguiEnc.playerAllies) {
    assert.equal(ally.buffStacks('buff.ganlu'), 17)
  }

  // 5. 破军：授予移形与 5 层势不可挡（100 免伤），2/3/5/6s 整秒衰减至移除
  const pojunEnc = CombatEncounterState.create(
    'sim-pojun',
    16n,
    { stats: swordBase, skills: [{ ability: pojun, abilityId: 'ability.pojun', level: 10, triggers: [] }] },
    [{ stats: tank, skills: [] }, { stats: tank, skills: [] }],
  )
  decideInitialActions(pojunEnc)
  advanceCombatTo(pojunEnc, 1.6)
  assert.equal(pojunEnc.player.buffStacks('buff.yixing'), 1)
  assert.equal(pojunEnc.player.buffStacks('buff.shibukedang'), 5)
  assert.equal(pojunEnc.player.buffTotal(11), 100)
  advanceCombatTo(pojunEnc, 2.1)
  assert.equal(pojunEnc.player.buffStacks('buff.shibukedang'), 4)
  advanceCombatTo(pojunEnc, 6.1)
  assert.equal(pojunEnc.player.buffStacks('buff.shibukedang'), 0)
})

test('追忆副本模拟：目录解析、单人/组队十波通关、现世动态等级重算与封魔阵免疫', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const dungeons = listDungeonEntries(liveCatalog)
  assert.equal(dungeons.length, 7)
  assert.deepEqual(
    dungeons.map(d => d.id).sort(),
    [
      'dungeon.buye-wangting',
      'dungeon.cangwu-tianshu-ruin',
      'dungeon.qingyun-secret-gorge',
      'dungeon.starfall-ancient-ruin',
      'dungeon.trail-boundary-rift',
      'dungeon.wumeng-sword-tomb',
      'dungeon.xuanhai-yingong',
    ],
  )
  for (const d of dungeons) {
    assert.equal(d.totalWaves, 10)
    assert.ok(d.baseLevel >= 1 && d.minMonsterLevel >= 1)
    assert.ok(liveCatalog.worldNodes.has(d.nodeId), `副本 ${d.id} 绑定的世界节点 ${d.nodeId} 应存在于世界目录`)
  }
  const qingyunEntry = dungeons.find(d => d.id === 'dungeon.qingyun-secret-gorge')
  const qingyunDef = liveCatalog.dungeons.get('dungeon.qingyun-secret-gorge')
  assert.ok(qingyunEntry && qingyunDef)
  const guaranteedLoot = qingyunDef.clearLootTable.find(e => e.kind === 'guaranteed')
  assert.ok(guaranteedLoot, '青云秘峡应配置至少 1 项通关保底材料')

  // 构造一名配装齐全的修士（Lv.25 + 灵根/特质/内功/强化 +18 成套武修装备与技能），稳定速通青云秘峡虚境与现世凡阶
  const makeStrongMember = (name, realmLevel = 25) => {
    const p = createDefaultProfile(liveCatalog)
    p.displayName = name
    p.realmLevel = realmLevel
    const fullExp = getRootCumulativeExpForLevel(ROOT_LEVEL_CAP)
    p.coreAttributes = {
      staminaExp: fullExp,
      meridiansExp: fullExp,
      attackExp: fullExp,
      boneExp: fullExp,
      agilityExp: fullExp,
      consciousnessExp: fullExp,
    }
    p.heavenGateEntered = true
    p.confirmedLinggen = { metal: 60, wood: 10, water: 10, fire: 10, earth: 10 }
    p.traitIds = ['trait.xuyi', 'trait.chujian', 'trait.dantiaowang', 'trait.xueqihuadun']
    p.unlockedTraits = p.traitIds.map(id => ({ id, level: 8, exp: 0 }))
    p.equipment = [
      { itemId: 'equipment.pogang-sword', enhancementLevel: 18 },
      { itemId: 'equipment.xuanjia-guard', enhancementLevel: 18 },
      { itemId: 'equipment.chijin-helmet', enhancementLevel: 18 },
      { itemId: 'equipment.liegang-armor', enhancementLevel: 18 },
      { itemId: 'equipment.tafeng-pants', enhancementLevel: 18 },
      { itemId: 'equipment.shouya-pendant', enhancementLevel: 18 },
    ]
    p.abilitySlots = [
      { abilityId: 'ability.taibai-jianjing', level: 25 },
      { abilityId: 'ability.pojun', level: 30 },
      { abilityId: 'ability.shunshan', level: 30 },
      { abilityId: 'ability.gangqi-huti', level: 25 },
      { abilityId: null, level: 1 },
    ]
    p.maxHitpoints = 50_000
    p.hitpoints = 50_000
    p.maxManapoints = 10_000
    p.manapoints = 10_000
    return p
  }

  const baseEnv = {
    formatVersion: 1,
    gameDataFingerprint: liveCatalog.fingerprint,
    capturedAtUnixSeconds: 1_700_000_000,
    nodes: [
      {
        nodeId: qingyunEntry.nodeId,
        buildings: [],
        effects: {
          combatHitpointRegen: 5,
          combatManapointRegen: 5,
          combatDamageReductionRatio: 0,
          monsterWeakenRatio: 0,
        },
        usages: [],
      },
    ],
  }

  // 1. 单人虚境·普通（d=0）连续挑战 2 次：精确完工停表、发放 2 次通关保底材料与通关灵石
  const soloClearRes = runSimulation({
    formatVersion: 1,
    nodeId: qingyunEntry.nodeId,
    dungeonId: 'dungeon.qingyun-secret-gorge',
    difficulty: 0,
    repeatCount: 2,
    durationSeconds: 3600,
    seed: '20261126',
    members: [makeStrongMember('青云剑修', 25)],
    environment: baseEnv,
  }, liveCatalog)

  assert.ok(soloClearRes.dungeonSummary)
  assert.equal(soloClearRes.dungeonSummary.dungeonId, 'dungeon.qingyun-secret-gorge')
  assert.equal(soloClearRes.dungeonSummary.requestedRuns, 2)
  assert.equal(soloClearRes.dungeonSummary.completedRuns, 2)
  assert.equal(soloClearRes.dungeonSummary.clearedRuns, 2)
  assert.equal(soloClearRes.dungeonSummary.failedRuns, 0)
  assert.deepEqual(soloClearRes.dungeonSummary.failedWaves, {})
  assert.equal(soloClearRes.dungeonSummary.energyPerRun, 30)
  assert.equal(soloClearRes.dungeonSummary.totalEnergySpent, 60)
  assert.ok(soloClearRes.simulatedSeconds > 80 && soloClearRes.simulatedSeconds < 600, '完成全部挑战次数后应立即停表')
  assert.equal(soloClearRes.members[0].encounters, 20, '2 次十波通关应累计 20 波遭遇')
  const soloStones = soloClearRes.members[0].items.find(i => i.itemId === 'currency.spirit-stone')?.quantity ?? 0
  const soloGuaranteedQty = soloClearRes.members[0].items.find(i => i.itemId === guaranteedLoot.itemId)?.quantity ?? 0
  assert.ok(soloStones >= qingyunDef.baseRewards.spiritStones * 2, '2 次虚境普通通关应发放至少 2 倍基准通关灵石')
  assert.ok(soloGuaranteedQty >= guaranteedLoot.minQuantity * 2, '2 次虚境普通通关应发放至少 2 倍保底材料')

  // 2. 追忆副本完全免疫节点封魔阵怪物削弱（monsterWeakenRatio = 0.5 与 0 结果逐字段严格一致）
  const weakenEnv = structuredClone(baseEnv)
  weakenEnv.nodes[0].effects.monsterWeakenRatio = 0.5
  const soloWithWeakenRes = runSimulation({
    formatVersion: 1,
    nodeId: qingyunEntry.nodeId,
    dungeonId: 'dungeon.qingyun-secret-gorge',
    difficulty: 0,
    repeatCount: 2,
    durationSeconds: 3600,
    seed: '20261126',
    members: [makeStrongMember('青云剑修', 25)],
    environment: weakenEnv,
  }, liveCatalog)
  assert.equal(soloWithWeakenRes.simulatedSeconds, soloClearRes.simulatedSeconds)
  assert.equal(soloWithWeakenRes.members[0].lifetimeExperience, soloClearRes.members[0].lifetimeExperience)
  assert.deepEqual(soloWithWeakenRes.members[0].combatStats, soloClearRes.members[0].combatStats)

  // 3. 现世·凡阶（d=3）动态等级重算 + 2 人组队独立结算：Lv.25 队伍在现世模式修为远高于虚境地狱（d=2）
  const virtualHellRes = runSimulation({
    formatVersion: 1,
    nodeId: qingyunEntry.nodeId,
    dungeonId: 'dungeon.qingyun-secret-gorge',
    difficulty: 2,
    repeatCount: 1,
    durationSeconds: 3600,
    seed: '99',
    members: [makeStrongMember('队长', 25), makeStrongMember('队员', 22)],
    environment: baseEnv,
  }, liveCatalog)
  const realityMundaneRes = runSimulation({
    formatVersion: 1,
    nodeId: qingyunEntry.nodeId,
    dungeonId: 'dungeon.qingyun-secret-gorge',
    difficulty: 3,
    repeatCount: 1,
    durationSeconds: 3600,
    seed: '99',
    members: [makeStrongMember('队长', 25), makeStrongMember('队员', 22)],
    environment: baseEnv,
  }, liveCatalog)
  assert.equal(realityMundaneRes.dungeonSummary?.clearedRuns, 1)
  assert.equal(realityMundaneRes.dungeonSummary?.energyPerRun, 60)
  assert.ok(
    realityMundaneRes.members[0].lifetimeExperience > virtualHellRes.members[0].lifetimeExperience * 2,
    'Lv.25 队伍在现世凡阶（动态对齐 Lv.25）获得的真实修为应显著高于固定低等级的虚境地狱',
  )
  assert.ok(realityMundaneRes.members[1].items.some(i => i.itemId === guaranteedLoot.itemId))
})

test('追忆副本模拟：团灭满状态重开统计通关率、全灭立判失败与单波 600s 超时保护', async () => {
  const { CombatOutcome } = await import('./combatModels.ts')
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const wumengDef = liveCatalog.dungeons.get('dungeon.wumeng-sword-tomb')
  assert.ok(wumengDef)
  const wumengGuaranteed = wumengDef.clearLootTable.find(e => e.kind === 'guaranteed')
  assert.ok(wumengGuaranteed)

  // 1. 战力不足角色连续挑战 3 次：每次团灭后自动满状态重开跑满 3 次，准确统计失败波次且不发第 10 波通关保底
  const weakMember = createDefaultProfile(liveCatalog)
  weakMember.realmLevel = 1
  weakMember.maxHitpoints = 40
  weakMember.hitpoints = 40
  const wipeRes = runSimulation({
    formatVersion: 1,
    nodeId: wumengDef.nodeId,
    dungeonId: 'dungeon.wumeng-sword-tomb',
    difficulty: 0,
    repeatCount: 3,
    durationSeconds: 3600,
    seed: '777',
    members: [weakMember],
    environment: {
      formatVersion: 1,
      gameDataFingerprint: liveCatalog.fingerprint,
      capturedAtUnixSeconds: 1_700_000_000,
      nodes: [{ nodeId: wumengDef.nodeId, buildings: [], effects: {}, usages: [] }],
    },
  }, liveCatalog)

  assert.ok(wipeRes.dungeonSummary)
  assert.equal(wipeRes.dungeonSummary.requestedRuns, 3)
  assert.equal(wipeRes.dungeonSummary.completedRuns, 3)
  assert.equal(wipeRes.dungeonSummary.clearedRuns, 0)
  assert.equal(wipeRes.dungeonSummary.failedRuns, 3)
  assert.deepEqual(wipeRes.dungeonSummary.failedWaves, { 1: 3 })
  assert.equal(wipeRes.dungeonSummary.totalEnergySpent, 90)
  assert.equal(wipeRes.members[0].deaths, 3)
  assert.equal(wipeRes.members[0].hitpoints, 1, '末次挑战团灭后按服务端 TerminateAtOneHp 保留 1 点气血')
  const playerStat = wipeRes.members[0].combatStats.find(s => s.unitKey === 'player')
  assert.ok(playerStat)
  const totalTaken = playerStat.damageTakenPhysical + playerStat.damageTakenSpell + playerStat.damageTakenTrue
  assert.ok(
    totalTaken >= wipeRes.members[0].maxHitpoints * 3,
    '第 1、2 次团灭重开时必须将角色恢复至满气血，累计承伤至少达到 3 倍生命上限',
  )
  assert.equal(
    wipeRes.members[0].items.some(i => i.itemId === wumengGuaranteed.itemId),
    false,
    '未通关第 10 波不得发放通关保底特殊材料',
  )

  // 2. 组队副本全员同时无存活单位时立即判负（不等候战内 15s 复活倒计时）
  const fastKillEnemy = createCombatantStats(10_000, 500, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical, {
    accuracy: 1_000_000,
  })
  const fragileAlly = createCombatantStats(50, 5, 0, 10.0, 1_000_000, 0, CombatDamageKind.Physical)
  const wipeEnc = CombatEncounterState.createAllied(
    'dungeon-wipe-immediate',
    1n,
    [{ stats: fragileAlly, skills: [] }, { stats: fragileAlly, skills: [] }],
    15.0,
    [{ stats: fastKillEnemy, skills: [] }],
  )
  wipeEnc.wipeEndsBattle = true
  decideInitialActions(wipeEnc)
  const wipeStep = advanceCombatTo(wipeEnc, 20.0)
  assert.equal(wipeStep.outcome, CombatOutcome.EnemyWon)
  assert.ok(wipeEnc.elapsedSeconds <= 2.5, '最后一名存活队友倒下瞬间应立即结束战斗，不得空等 15s 复活计时')

  // 3. 单波 600s 超时熔断保护：纯肉盾死锁对局在 600s 精确判负退出
  const immortalTank = createCombatantStats(1_000_000, 1, 500, 2.0, 1_000_000, 0, CombatDamageKind.Physical)
  const timeoutEnc = CombatEncounterState.create(
    'dungeon-wave-timeout',
    2n,
    { stats: immortalTank, skills: [] },
    [{ stats: immortalTank, skills: [] }],
  )
  timeoutEnc.maxBattleSeconds = 600
  decideInitialActions(timeoutEnc)
  const timeoutStep = advanceCombatTo(timeoutEnc, 1200)
  assert.equal(timeoutStep.outcome, CombatOutcome.EnemyWon)
  assert.equal(timeoutEnc.timedOut, true)
  assert.ok(Math.abs(timeoutEnc.elapsedSeconds - 600) <= 1e-6)

  // 4. 超时终局必须补传 events 触发血气化盾残盾转治疗事件
  const shieldTank = {
    ...createCombatantStats(1_000_000, 1, 500, 2.0, 1_000_000, 0, CombatDamageKind.Physical),
    traits: ['trait.xueqihuadun'],
  }
  const shieldTimeoutEnc = CombatEncounterState.create(
    'dungeon-wave-timeout-shield',
    3n,
    { stats: shieldTank, skills: [] },
    [{ stats: immortalTank, skills: [] }],
  )
  shieldTimeoutEnc.maxBattleSeconds = 10
  shieldTimeoutEnc.player.hitpoints = 500_000
  shieldTimeoutEnc.player.shield = 120_000
  decideInitialActions(shieldTimeoutEnc)
  const shieldTimeoutStep = advanceCombatTo(shieldTimeoutEnc, 20)
  assert.equal(shieldTimeoutStep.outcome, CombatOutcome.EnemyWon)
  assert.equal(shieldTimeoutEnc.timedOut, true)
  assert.ok(
    shieldTimeoutStep.events.some((ev) => ev.abilityId === 'trait.xueqihuadun' && ev.healing > 0),
    '单波超时收尾时血气化盾残盾回血必须产出 CombatEvent',
  )
})

test('符箓与阵法技艺每级独立 +1% 伤害增幅在 TS 模拟器与服务端 1:1 一致（抗性穿甲前生效且不放大维持代价）', async () => {
  const { resolveAttributesCore, playerAttributesToCombatantStats } = await import('./attributeResolver.ts')
  const { resolveConsumableStrikePower } = await import('./combatEngine.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())

  const cumulativeTechExp = (targetLevel) =>
    liveCatalog.realmProgression.discountedExpToNext.slice(0, targetLevel).reduce((acc, v) => acc + v, 0)

  const zeroCore = {
    staminaExp: 0,
    meridiansExp: 0,
    attackExp: 0,
    boneExp: 0,
    agilityExp: 0,
    consciousnessExp: 0,
  }
  const attrs = resolveAttributesCore(
    1,
    [],
    [],
    [],
    null,
    zeroCore,
    [],
    liveCatalog,
    null,
    null,
    null,
    { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
    0,
    {
      talisman: cumulativeTechExp(25),
      formation: cumulativeTechExp(40),
      alchemy: cumulativeTechExp(10),
    },
  )
  assert.equal(attrs.talismanDamageBonusPoints, 25)
  assert.equal(attrs.formationDamageBonusPoints, 40)
  const combatStats = playerAttributesToCombatantStats(attrs, 0)
  assert.equal(combatStats.talismanDamageBonusPoints, 25)
  assert.equal(combatStats.formationDamageBonusPoints, 40)

  // 雷击符原始威力按 talismanDamageBonusPoints 放大，不受 formationDamageBonusPoints 影响
  const leijiItem = liveCatalog.items.get('item.leiji-talisman')
  assert.ok(leijiItem && leijiItem.consumable?.strike)
  const baseCaster = createCombatantStats(1_000, 10, 0, 2, 100, 0, CombatDamageKind.Physical, {
    maxManapoints: 100,
    spellAttack: 50,
  })
  const power0 = resolveConsumableStrikePower(leijiItem, leijiItem.consumable.strike, baseCaster)
  const powerTalisman50 = resolveConsumableStrikePower(leijiItem, leijiItem.consumable.strike, {
    ...baseCaster,
    talismanDamageBonusPoints: 50,
  })
  const powerFormation50 = resolveConsumableStrikePower(leijiItem, leijiItem.consumable.strike, {
    ...baseCaster,
    formationDamageBonusPoints: 50,
  })
  assert.equal(power0, 120)
  assert.equal(powerTalisman50, 180)
  assert.equal(powerFormation50, 120)

  // 天雷阵与血煞阵反击伤害在抗性穿甲前按 formationDamageBonusPoints 放大，不放大耗蓝与自损代价
  const runDiskBattle = (buffId, formationBonusPoints, talismanBonusPoints) => {
    const pStats = createCombatantStats(10_000, 10, 0, 0.5, 1_000_000, 0, CombatDamageKind.Physical, {
      spellAttack: 100,
      maxManapoints: 10_000,
      hpRegen: 0,
      mpRegen: 0,
      formationDamageBonusPoints: formationBonusPoints,
      talismanDamageBonusPoints: talismanBonusPoints,
    })
    const eStats = createCombatantStats(500_000, 0, 100, 100, 1, 0, CombatDamageKind.Physical, {
      magicResistance: 100,
      resistanceBase: 100,
    })
    const enc = CombatEncounterState.create('ts-formation-tech', 12345n, { stats: pStats, skills: [] }, [{ stats: eStats, skills: [] }])
    enc.player.hitpoints = 5_000
    enc.player.addBuff({
      buffId,
      expiresAtSeconds: 999,
      stacks: 1,
      name: buffId,
      resetOnWave: false,
      missingHitpointsPerStack: 0,
      effects: null,
      statRatios: null,
      sourceUnitId: null,
    })
    decideInitialActions(enc)
    const res = advanceCombatTo(enc, 25)
    return { enc, res }
  }

  const t0 = runDiskBattle('formation.tianlei', 0, 0)
  const tForm50 = runDiskBattle('formation.tianlei', 50, 0)
  const tTalisman50 = runDiskBattle('formation.tianlei', 0, 50)
  const tHit0 = t0.res.events.find(e => e.abilityId === 'item.tianlei-formation-disk')
  const tHit50 = tForm50.res.events.find(e => e.abilityId === 'item.tianlei-formation-disk')
  const tHitTalisman = tTalisman50.res.events.find(e => e.abilityId === 'item.tianlei-formation-disk')
  assert.ok(tHit0 && tHit50 && tHitTalisman)
  assert.ok(Math.abs(tHit0.damage - categoryResistanceDamage(60, 100)) < 1e-6)
  assert.ok(Math.abs(tHit50.damage - categoryResistanceDamage(90, 100)) < 1e-6)
  assert.ok(Math.abs(tHit0.damage - tHitTalisman.damage) < 1e-9)
  assert.ok(Math.abs(t0.enc.player.manapoints - tForm50.enc.player.manapoints) < 1e-9, '天雷阵耗蓝不得被阵法增伤放大')

  const x0 = runDiskBattle('formation.xuesha', 0, 0)
  const xForm50 = runDiskBattle('formation.xuesha', 50, 0)
  const xTalisman50 = runDiskBattle('formation.xuesha', 0, 50)
  const xHit0 = x0.res.events.find(e => e.abilityId === 'item.xuesha-formation-disk' && e.damage > 0)
  const xHeal0 = x0.res.events.find(e => e.abilityId === 'item.xuesha-formation-disk' && e.healing > 0)
  const xHit50 = xForm50.res.events.find(e => e.abilityId === 'item.xuesha-formation-disk' && e.damage > 0)
  const xHeal50 = xForm50.res.events.find(e => e.abilityId === 'item.xuesha-formation-disk' && e.healing > 0)
  const xHitTalisman = xTalisman50.res.events.find(e => e.abilityId === 'item.xuesha-formation-disk' && e.damage > 0)
  assert.ok(xHit0 && xHeal0 && xHit50 && xHeal50 && xHitTalisman)
  assert.ok(Math.abs(xHit0.damage - categoryResistanceDamage(1000, 100)) < 1e-6)
  assert.ok(Math.abs(xHit50.damage - categoryResistanceDamage(1500, 100)) < 1e-6)
  assert.equal(xHit0.healing, 0)
  assert.equal(xHit50.healing, 0)
  assert.equal(xHeal0.targetId, 'player')
  assert.equal(xHeal50.targetId, 'player')
  assert.ok(Math.abs(xHeal0.healing - xHit0.damage) < 1e-6)
  assert.ok(Math.abs(xHeal50.healing - xHit50.damage) < 1e-6)
  assert.ok(Math.abs(xHit0.damage - xHitTalisman.damage) < 1e-9)
})

test('双抗反伤固定为无五行物理伤害，不随原攻击类型，未命中和零伤不触发', () => {
  function runReflect(attack, evasion) {
    const reflector = createCombatantStats(1000, 10, 160, 100, 0, evasion, CombatDamageKind.Physical, {
      magicResistance: 240,
      resistanceBase: 100,
      critical: 1_000_000_000,
      traits: ['trait.huoshen', 'trait.ranhun'],
      effects: { hpDrainPoints: 0, mpDrainPoints: 0, damageReflectPoints: 25, healingBonusPoints: 0, threatOnTakenPoints: 0 },
    })
    const attacker = createCombatantStats(1000, attack, 400, 1, 0, 1_000_000_000, CombatDamageKind.Spell, {
      element: CombatElement.Fire,
      physicalDamageReductionPoints: 100,
    })
    const enc = CombatEncounterState.create('reflect', 42n, { stats: reflector, skills: [] }, [{ stats: attacker, skills: [] }])
    enc.statsBook = new CombatUnitStatsBook()
    decideInitialActions(enc)
    return { enc, events: advanceCombatTo(enc, 1.1).events }
  }

  const { enc, events: [incoming, reflection, ...otherEvents] } = runReflect(300, 0)
  assert.equal(incoming.damageKind, CombatDamageKind.Spell)
  assert.ok(incoming.damage > 0)
  assert.equal(reflection.damageKind, CombatDamageKind.Physical)
  assert.equal(reflection.hit, true)
  assert.equal(reflection.critical, false)
  assert.equal(reflection.damage, 10)
  assert.equal(enc.enemies[0].hitpoints, 990)
  assert.equal(enc.enemies[0].buffStacks('buff.ranhun'), 0)
  assert.equal(otherEvents.length, 0)

  const dealt = enc.statsBook.entries.find(e => e.unitKey === enc.player.id)
  assert.equal(dealt.damageDealtByElement.none, 10)
  assert.equal(dealt.damageDealtByElement.fire, 0)
  const taken = enc.statsBook.entries.find(e => e.unitKey === enc.enemies[0].id)
  assert.equal(taken.damageMitigatedPhysical, 90)

  const miss = runReflect(300, 1_000_000_000).events
  assert.equal(miss.length, 1)
  assert.equal(miss[0].hit, false)
  const zero = runReflect(0, 0).events
  assert.equal(zero.length, 1)
  assert.equal(zero[0].hit, true)
  assert.equal(zero[0].damage, 0)
})

test('前端模拟器对称遭遇：双侧均识别为玩家、右侧阵盘反击生效、同刻致命互杀判平且满血吸血对称', () => {
  const stats = createCombatantStats(1_000, 200, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical, {
    spellAttack: 100,
    maxManapoints: 10_000,
    critical: 0,
    hpRegen: 0,
    mpRegen: 0,
    effects: { hpDrainPoints: 25, mpDrainPoints: 0, damageReflectPoints: 0, healingBonusPoints: 0, threatOnTakenPoints: 0 },
  })

  // 1. 双侧均识别为 Player，is-player / has-player 触发器对称成立
  const sym = CombatEncounterState.createSymmetric('ts-sym-1', 42n, [{ stats, skills: [] }], [{ stats, skills: [] }])
  assert.equal(sym.isSymmetric, true)
  assert.equal(sym.sideA[0].isPlayer, true)
  assert.equal(sym.sideB[0].isPlayer, true)
  const isPlayerTrigger = [{ dependency: 'target-enemy', condition: 'is-player', comparator: 'is-active', value: 1 }]
  assert.equal(evaluateTriggers(isPlayerTrigger, sym.sideA[0], sym.sideB[0], sym.sideA, sym.sideB, 0), true)
  assert.equal(evaluateTriggers(isPlayerTrigger, sym.sideB[0], sym.sideA[0], sym.sideB, sym.sideA, 0), true)

  // 2. 同刻满血互砍 + 25% 吸血：双方剩余气血严格相等，最终同刻互杀判平
  decideInitialActions(sym)
  const r1 = advanceCombatTo(sym, 1.0)
  assert.ok(Math.abs(sym.sideA[0].hitpoints - sym.sideB[0].hitpoints) < 1e-9, '同刻互砍加吸血后双方剩余气血必须完全相等')
  assert.ok(r1.events.some(e => e.attackerId === sym.sideA[0].id && e.healing > 0))
  assert.ok(r1.events.some(e => e.attackerId === sym.sideB[0].id && e.healing > 0))
  const rEnd = advanceCombatTo(sym, 20)
  assert.equal(rEnd.outcome, 3, '完全镜像同刻互杀应判平 (CombatOutcome.Draw=3)')

  // 3. 右侧单位持有天雷阵盘，受攻击后反击伤害正常触发
  const tankStats = createCombatantStats(100_000, 50, 0, 0.5, 1_000_000, 0, CombatDamageKind.Physical, {
    spellAttack: 120,
    maxManapoints: 10_000,
    critical: 0,
    hpRegen: 0,
    mpRegen: 0,
  })
  const diskEnc = CombatEncounterState.createSymmetric('ts-sym-disk', 77n, [{ stats: tankStats, skills: [] }], [{ stats: tankStats, skills: [] }])
  diskEnc.sideB[0].addBuff({
    buffId: 'formation.tianlei',
    expiresAtSeconds: 999,
    stacks: 1,
    name: 'formation.tianlei',
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  decideInitialActions(diskEnc)
  const diskRes = advanceCombatTo(diskEnc, 25)
  assert.ok(
    diskRes.events.some(e => e.attackerId === diskEnc.sideB[0].id && e.targetId === diskEnc.sideA[0].id && e.abilityId === 'item.tianlei-formation-disk' && e.damage > 0),
    '右侧单位携带天雷阵盘时必须能正常触发反击',
  )
})

test('新流派机制模拟：护盾卖血与迸裂、天罡断岳独立受击叠层、养剑藏锋闪身步、五符箓与符法天命组队结算', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const gangqi = liveCatalog.abilities.get('ability.gangqi-huti')
  const benglie = liveCatalog.abilities.get('ability.benglie')
  const tiangang = liveCatalog.abilities.get('ability.tiangang-duanyue')
  assert.ok(gangqi && benglie && tiangang, '三项新增武学应存在于模拟器目录')

  // 1. 血气化盾 + 蓄意 + 战后盾转血（受治疗增幅加成）
  const xueqiStats = createCombatantStats(1_000, 500, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical, {
    traits: ['trait.xueqihuadun', 'trait.xuyi'],
    effects: { hpDrainPoints: 0, mpDrainPoints: 0, damageReflectPoints: 0, healingBonusPoints: 50, threatOnTakenPoints: 0 },
  })
  const weakDummy = createCombatantStats(300, 0, 0, 100, 0, 0, CombatDamageKind.Physical)
  const xueqiEnc = CombatEncounterState.create('ts-xueqi', 101n, { stats: xueqiStats, skills: [] }, [{ stats: weakDummy, skills: [] }])
  decideInitialActions(xueqiEnc)
  assert.ok(Math.abs(xueqiEnc.player.hitpoints - 200) < 1e-9)
  assert.ok(Math.abs(xueqiEnc.player.shield - 800) < 1e-9)
  assert.ok(Math.abs(xueqiEnc.player.buffStacks('buff.xuyi') - 800) < 1e-9)
  const xueqiRes = advanceCombatTo(xueqiEnc, 5.0)
  assert.equal(xueqiRes.outcome, 1)
  assert.ok(Math.abs(xueqiEnc.player.hitpoints - 1_000) < 1e-9)
  assert.equal(xueqiEnc.player.shield, 0)
  assert.ok(xueqiRes.events.some(e => e.abilityId === 'trait.xueqihuadun' && e.healing > 0))

  // 2. 罡气护体 + 迸裂（5% 最大生命消耗、清空护盾并按 100%AD + 10%MaxHP + 100%消耗护盾 + 50 爆发）
  const shieldCasterStats = createCombatantStats(2_000, 100, 0, 100, 1_000_000, 0, CombatDamageKind.Physical, {
    maxManapoints: 500,
  })
  const zeroArmorEnemy = createCombatantStats(20_000, 0, 0, 100, 0, 0, CombatDamageKind.Physical)
  const benglieEnc = CombatEncounterState.create(
    'ts-benglie',
    102n,
    {
      stats: shieldCasterStats,
      skills: [
        { ability: gangqi, abilityId: 'ability.gangqi-huti', level: 1, triggers: [] },
        { ability: benglie, abilityId: 'ability.benglie', level: 1, triggers: [] },
      ],
    },
    [{ stats: zeroArmorEnemy, skills: [] }],
  )
  decideInitialActions(benglieEnc)
  advanceCombatTo(benglieEnc, 1.05)
  assert.ok(Math.abs(benglieEnc.player.shield - 400) < 1e-9)
  assert.ok(Math.abs(benglieEnc.player.hitpoints - 1_900) < 1e-9)
  const benglieRes = advanceCombatTo(benglieEnc, 2.6)
  assert.equal(benglieEnc.player.shield, 0)
  const benglieHit = benglieRes.events.find(e => e.abilityId === 'ability.benglie')
  assert.ok(benglieHit && Math.abs(benglieHit.damage - categoryResistanceDamage(750, 0)) < 1e-6)

  // 3. 天罡断岳：5s 吟唱期间多段连击只算 1 次受击叠 1 层天罡，释放时先吃天罡 +10%/层再乘 (1 + 0.2*层) 后清空天罡
  const multiHitSkill = {
    id: 'test.multihit',
    name: '十连击',
    category: 'physical',
    element: 'none',
    targetType: 'targetEnemy',
    cooldownMilliseconds: 10000,
    castMilliseconds: 1000,
    manaCost: 0,
    damageRatio: 0.1,
    flatDamage: 1,
    hitCount: 5,
  }
  const tgCaster = createCombatantStats(10_000, 100, 0, 100, 1_000_000, 0, CombatDamageKind.Physical, { maxManapoints: 2_000 })
  const multiAttacker = createCombatantStats(50_000, 10, 0, 2.0, 1_000_000, 0, CombatDamageKind.Physical)
  const tgEnc = CombatEncounterState.create(
    'ts-tiangang',
    103n,
    { stats: tgCaster, skills: [{ ability: tiangang, abilityId: 'ability.tiangang-duanyue', level: 1, triggers: [] }] },
    [{ stats: multiAttacker, skills: [{ ability: multiHitSkill, abilityId: 'test.multihit', level: 1, triggers: [] }] }],
  )
  decideInitialActions(tgEnc)
  advanceCombatTo(tgEnc, 1.1)
  assert.equal(tgEnc.player.buffStacks('buff.tiangang'), 1)
  advanceCombatTo(tgEnc, 3.1)
  assert.equal(tgEnc.player.buffStacks('buff.tiangang'), 2)
  const tgRes = advanceCombatTo(tgEnc, 5.1)
  const tgHit = tgRes.events.find(e => e.abilityId === 'ability.tiangang-duanyue')
  assert.ok(tgHit)
  const expectedTgDmg = categoryResistanceDamage(400, 0) * 1.2 * 1.4
  assert.ok(Math.abs(tgHit.damage - expectedTgDmg) < 1e-6, `天罡断岳 2 层伤害应为 ${expectedTgDmg}，实际 ${tgHit.damage}`)
  assert.equal(tgEnc.player.buffStacks('buff.tiangang'), 0)

  // 4. 养剑术 + 藏锋：不普攻，每整秒叠 1 层剑意，技能造成直伤后清空剑意
  const delayedSlash = {
    id: 'test.slash',
    name: '拔剑',
    category: 'physical',
    element: 'metal',
    targetType: 'targetEnemy',
    cooldownMilliseconds: 10000,
    castMilliseconds: 500,
    manaCost: 0,
    damageRatio: 1.0,
    flatDamage: 0,
  }
  const cangfengCaster = createCombatantStats(5_000, 100, 0, 0.5, 1_000_000, 0, CombatDamageKind.Physical, {
    traits: ['trait.yangjianshu', 'trait.cangfeng'],
    skillBonusPoints: 10,
  })
  const cfEnc = CombatEncounterState.create(
    'ts-yangjian-cangfeng',
    104n,
    {
      stats: cangfengCaster,
      skills: [
        {
          ability: delayedSlash,
          abilityId: 'test.slash',
          level: 1,
          triggers: [{ dependency: 'self', condition: 'buff-stacks', buffId: 'buff.jianyi', comparator: 'greater-than-equal', value: 2 }],
        },
      ],
    },
    [{ stats: zeroArmorEnemy, skills: [] }],
  )
  decideInitialActions(cfEnc)
  const cfWait = advanceCombatTo(cfEnc, 2.05)
  assert.equal(cfWait.events.filter(e => e.attackerId === 'player').length, 0, '藏锋期间不得打出普通攻击')
  assert.equal(cfEnc.player.buffStacks('buff.jianyi'), 2, '2 秒未造成直伤应叠 2 层剑意')
  assert.ok(Math.abs(cfEnc.player.effectiveStats.attackPower - 160) < 1e-9, '2 层剑意应提升 60% 物理攻击')
  const cfSlash = advanceCombatTo(cfEnc, 2.6)
  assert.equal(cfSlash.events.length, 1)
  assert.equal(cfEnc.player.buffStacks('buff.jianyi'), 0, '造成直接伤害后剑意应全部清空')

  // 5. 闪身步：闪避获移形，Lv.1 冷却 3s，Lv.20 反比例缩至 1.5s
  const dodgeMaster = createCombatantStats(5_000, 10, 0, 100, 100, 1_000_000, CombatDamageKind.Physical, {
    traits: ['trait.shanshenbu'],
    traitLevels: { 'trait.shanshenbu': 20 },
  })
  const fastPoker = createCombatantStats(5_000, 10, 0, 1.0, 1, 0, CombatDamageKind.Physical)
  const ssbEnc = CombatEncounterState.create('ts-shanshenbu', 105n, { stats: dodgeMaster, skills: [] }, [{ stats: fastPoker, skills: [] }])
  decideInitialActions(ssbEnc)
  advanceCombatTo(ssbEnc, 1.05)
  assert.equal(ssbEnc.player.buffStacks('buff.yixing'), 1)
  advanceCombatTo(ssbEnc, 2.05)
  assert.equal(ssbEnc.player.buffStacks('buff.yixing'), 1)
  advanceCombatTo(ssbEnc, 3.05)
  assert.equal(ssbEnc.player.buffStacks('buff.yixing'), 2)

  // 6. 符法·天命 + 符法·疾 + 符法·破阵 + 符法·天罡 + 五种新符箓（单人与组队 runSimulation）
  // 固定能持续交战并跨过符箓冷却的地点，不依赖首个节点的排序与难度。
  const nodeId = 'node.cloud-gate'
  assert.ok(listCombatNodeIds(liveCatalog).includes(nodeId))
  const makeTalismanMage = (name) => {
    const p = createDefaultProfile(liveCatalog)
    p.displayName = name
    p.realmLevel = 25
    p.maxHitpoints = 10_000
    p.hitpoints = 10_000
    p.maxManapoints = 10_000
    p.manapoints = 10_000
    p.traitIds = ['trait.fufatianming', 'trait.fufaji', 'trait.fufapozhen', 'trait.fufatiangang', 'trait.bukandaowo']
    p.unlockedTraits = [
      { id: 'trait.fufatianming', level: 1, exp: 0 },
      { id: 'trait.fufaji', level: 1, exp: 0 },
      { id: 'trait.fufapozhen', level: 10, exp: 0 },
      { id: 'trait.fufatiangang', level: 1, exp: 0 },
      { id: 'trait.bukandaowo', level: 5, exp: 0 },
    ]
    p.abilitySlots = [
      { abilityId: null, level: 1 },
      { abilityId: 'item.jian-talisman', level: 1 },
      { abilityId: 'item.nuyan-talisman', level: 1 },
      { abilityId: 'item.dingshen-talisman', level: 1 },
      { abilityId: null, level: 1 },
    ]
    p.combatAutoUseSlots = [
      { actionType: 'combat', slotIndex: 0, itemId: 'item.shenxing-talisman', quantity: 50, enabled: true, remainingDurationSeconds: 0, cooldownUntilUnixSeconds: 0, group: 'general' },
      { actionType: 'combat', slotIndex: 1, itemId: 'item.yinshen-talisman', quantity: 50, enabled: true, remainingDurationSeconds: 0, cooldownUntilUnixSeconds: 0, group: 'general' },
    ]
    p.assets = [
      { itemId: 'item.jian-talisman', variant: '', quantity: 50 },
      { itemId: 'item.nuyan-talisman', variant: '', quantity: 50 },
      { itemId: 'item.dingshen-talisman', variant: '', quantity: 50 },
      { itemId: 'item.shenxing-talisman', variant: '', quantity: 50 },
      { itemId: 'item.yinshen-talisman', variant: '', quantity: 50 },
    ]
    return p
  }
  const env = {
    formatVersion: 1,
    gameDataFingerprint: liveCatalog.fingerprint,
    capturedAtUnixSeconds: 1_700_000_000,
    nodes: [{ nodeId, buildings: [], effects: { combatHitpointRegen: 0, combatManapointRegen: 500, combatDamageReductionRatio: 0, monsterWeakenRatio: 0 }, usages: [] }],
  }
  const soloTalismanRes = runSimulation({
    formatVersion: 1,
    nodeId,
    difficulty: 0,
    durationSeconds: 60,
    seed: '20261127',
    members: [makeTalismanMage('天命符师')],
    environment: env,
  }, liveCatalog)
  const m0 = soloTalismanRes.members[0]
  assert.ok(m0.itemsLost.some(x => x.itemId === 'item.jian-talisman' && x.quantity >= 2), '符法·疾缩短 80% 冷却至 12s，60 秒内术法槽血剑符应多次瞬发')
  assert.ok(m0.itemsLost.some(x => x.itemId === 'item.shenxing-talisman'), '神行符应正常消耗触发')
  assert.ok(m0.itemsLost.some(x => x.itemId === 'item.yinshen-talisman'), '隐身符应正常消耗触发')
  assert.ok(m0.combatAutoUseSlots.some(s => s.group === 'ability' && s.itemId === 'item.jian-talisman' && s.cooldownUntilUnixSeconds > 0), '结算快照应导出主动术法槽符箓冷却')

  const partyTalismanRes = runSimulation({
    formatVersion: 1,
    nodeId,
    difficulty: 0,
    durationSeconds: 45,
    seed: '20261127',
    members: [makeTalismanMage('符修甲'), makeTalismanMage('符修乙')],
    environment: env,
  }, liveCatalog)
  assert.ok(partyTalismanRes.members[0].itemsLost.some(x => x.itemId === 'item.jian-talisman'))
  assert.ok(partyTalismanRes.members[1].itemsLost.some(x => x.itemId === 'item.jian-talisman'))
  assert.ok(partyTalismanRes.members[1].combatAutoUseSlots.some(s => s.group === 'ability'))
})

test('全系统 Buff 层数整数化不变量：蓄意浮点实伤向下取整、同刻波次一致且写入入口无小数层数', async () => {
  const { addRanhunStacks, applyCombatDamage } = await import('./combatEngine.ts')
  const { SimultaneousCombatWave } = await import('./simultaneousWave.ts')

  const xuyiStats = createCombatantStats(500, 10, 0, 10, 100, 0, CombatDamageKind.Physical, {
    traits: ['trait.xuyi'],
    traitLevels: { 'trait.xuyi': 2 },
  })
  const dummyStats = createCombatantStats(500, 10, 0, 10, 100, 0, CombatDamageKind.Physical)

  const enc = CombatEncounterState.create('ts-xuyi-int', 1n, { stats: xuyiStats, skills: [] }, [{ stats: dummyStats, skills: [] }])
  applyCombatDamage(enc, enc.enemies[0], enc.player, 25.33)
  assert.equal(enc.player.buffStacks('buff.xuyi'), 26)
  applyCombatDamage(enc, enc.enemies[0], enc.player, 0.4)
  assert.equal(enc.player.buffStacks('buff.xuyi'), 26)

  const waveEnc = CombatEncounterState.create('ts-xuyi-wave-int', 1n, { stats: xuyiStats, skills: [] }, [{ stats: dummyStats, skills: [] }])
  const wave = new SimultaneousCombatWave(0)
  waveEnc.activeWave = wave
  applyCombatDamage(waveEnc, waveEnc.enemies[0], waveEnc.player, 25.33)
  applyCombatDamage(waveEnc, waveEnc.enemies[0], waveEnc.player, 0.4)
  const waveEvents = []
  wave.commit(waveEnc, waveEvents)
  waveEnc.activeWave = null
  assert.equal(waveEnc.player.buffStacks('buff.xuyi'), 26)

  enc.player.setBuff({ buffId: 'buff.test.set', expiresAtSeconds: 10, stacks: 7.89, name: '测试', resetOnWave: true, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null })
  assert.equal(enc.player.buffStacks('buff.test.set'), 7)
  enc.player.addBuff({ buffId: 'buff.test.add', expiresAtSeconds: 10, stacks: 3.99, name: '测试2', resetOnWave: true, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null })
  assert.equal(enc.player.buffStacks('buff.test.add'), 3)
  enc.player.replaceBuffs([{ buffId: 'buff.test.rep', expiresAtSeconds: 10, stacks: 12.6, name: '测试3', resetOnWave: true, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null }])
  assert.equal(enc.player.buffStacks('buff.test.rep'), 12)
  addRanhunStacks(enc.enemies[0], enc.player, 4.75, 1, enc)
  assert.equal(enc.player.buffStacks('buff.ranhun'), 4)
})

test('追忆副本核心装备：品阶跃迁与恶雷/坚决·参天决意/星陨/青冥剑意四大机制被动', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const {
    EquipmentIds,
    EquipmentPassives,
    resolveEquipmentPassives,
  } = await import('./rules.ts')

  // 1. 配表品阶与被动位掩码解析
  assert.equal(liveCatalog.rawItems.get('item.qingyun-secret-crystal')?.tier, 3)
  assert.equal(liveCatalog.rawItems.get('item.boundary-spirit-shard')?.tier, 3)
  assert.equal(liveCatalog.rawItems.get('item.starfall-astral-core')?.tier, 4)
  assert.equal(liveCatalog.rawItems.get('item.wumeng-sword-soul')?.tier, 5)
  assert.equal(liveCatalog.rawItems.get('item.cangwu-tianshu-crystal')?.tier, 5)
  assert.equal(liveCatalog.rawEquipments.get(EquipmentIds.ChanghuPendant)?.quality, 3)
  assert.equal(liveCatalog.rawEquipments.get(EquipmentIds.GoldenApeCloak)?.quality, 3)
  assert.equal(liveCatalog.rawEquipments.get(EquipmentIds.StarfallCrown)?.quality, 4)
  assert.equal(liveCatalog.rawEquipments.get(EquipmentIds.WuyinSpiritSword)?.quality, 5)
  assert.equal(liveCatalog.rawEquipments.get(EquipmentIds.CangwuTianshuStaff)?.quality, 5)

  const mask = resolveEquipmentPassives([
    EquipmentIds.ChanghuPendant,
    EquipmentIds.GoldenApeCloak,
    EquipmentIds.StarfallCrown,
    EquipmentIds.WuyinSpiritSword,
    EquipmentIds.CangwuTianshuStaff,
  ])
  assert.equal(
    mask,
    EquipmentPassives.Elei |
      EquipmentPassives.Jianjue |
      EquipmentPassives.Xingyun |
      EquipmentPassives.QingmingJianyi |
      EquipmentPassives.XuanshuYanfa,
  )

  // 2. 恶雷：暴击附加 100%AD+50%AP 木属性术法伤害，固定 5s 冷却不受 CDR 影响
  const eleiAtk = createCombatantStats(5000, 100, 0, 1.0, 10_000, 0, CombatDamageKind.Physical, {
    spellAttack: 80,
    critical: 1_000_000,
    cooldownReductionPoints: 300,
    equipmentPassives: EquipmentPassives.Elei,
  })
  const dummyEnemy = createCombatantStats(50_000, 0, 0, 100, 0, 0, CombatDamageKind.Physical)
  const eleiEnc = CombatEncounterState.create('ts-elei', 42n, { stats: eleiAtk, skills: [] }, [{ stats: dummyEnemy, skills: [] }])
  decideInitialActions(eleiEnc)
  const eleiRes = advanceCombatTo(eleiEnc, 6.5)
  const eleiHits = eleiRes.events.filter((e) => e.abilityId === EquipmentIds.ChanghuPendant)
  assert.equal(eleiHits.length, 2)
  assert.ok(Math.abs(eleiHits[0].atSeconds - 1.0) < 1e-6)
  assert.ok(Math.abs(eleiHits[1].atSeconds - 6.0) < 1e-6)
  assert.ok(Math.abs(eleiHits[0].damage - categoryResistanceDamage(140, 0)) < 1e-6)

  // 3. 坚决与参天决意：受击 +1% 双抗封顶 30 层，满层后普攻与主动技能完成均对全体敌方造成 20%甲+20%抗 土系物理伤害
  const healAbility = {
    id: 'ability.test-self-heal',
    category: 'spell',
    effectType: 'heal',
    flatHealing: 10,
    castMilliseconds: 1000,
    cooldownMilliseconds: 5000,
    targetType: 'self',
  }
  const jianjuePlayer = createCombatantStats(100_000, 50, 100, 2.0, 10_000, 0, CombatDamageKind.Physical, {
    magicResistance: 200,
    equipmentPassives: EquipmentPassives.Jianjue,
  })
  const fastEnemy = createCombatantStats(50_000, 10, 0, 0.1, 10_000, 0, CombatDamageKind.Physical)
  const jianjueEnc = CombatEncounterState.createAllied(
    'ts-jianjue',
    7n,
    [{ stats: jianjuePlayer, skills: [{ ability: healAbility, level: 1, triggers: [] }] }],
    0,
    [{ stats: fastEnemy, skills: [] }, { stats: dummyEnemy, skills: [] }],
  )
  decideInitialActions(jianjueEnc)
  advanceCombatTo(jianjueEnc, 1.0)
  assert.equal(jianjueEnc.player.buffStacks('buff.jianjue'), 10)
  assert.ok(Math.abs(jianjueEnc.player.effectiveStats.defense - 110) < 1e-6)
  assert.ok(Math.abs(jianjueEnc.player.effectiveStats.magicResistance - 220) < 1e-6)

  const jianjuePhase2 = advanceCombatTo(jianjueEnc, 5.5)
  assert.equal(jianjueEnc.player.buffStacks('buff.jianjue'), 30)
  assert.equal(jianjueEnc.player.buffStacks('buff.cantian-jueyi'), 1)
  const cantianBasic = jianjuePhase2.events.filter((e) => e.abilityId === 'buff.cantian-jueyi')
  assert.equal(cantianBasic.length, 2)
  assert.ok(Math.abs(cantianBasic[0].damage - categoryResistanceDamage(78, 0)) < 1e-6)

  const jianjuePhase3 = advanceCombatTo(jianjueEnc, 7.2)
  const cantianSkill = jianjuePhase3.events.filter(
    (e) => e.abilityId === 'buff.cantian-jueyi' && Math.abs(e.atSeconds - 7.0) < 1e-6,
  )
  assert.equal(cantianSkill.length, 2)

  // 4. 星陨：10.0s 自然边界轰击全体存活敌方（200%AD+100%AP 火系物理）并施加 20%AD+10%AP 层燃烧
  const xingyunPlayer = createCombatantStats(10_000, 100, 0, 100, 10_000, 0, CombatDamageKind.Physical, {
    spellAttack: 50,
    equipmentPassives: EquipmentPassives.Xingyun,
  })
  const xingyunEnc = CombatEncounterState.create(
    'ts-xingyun',
    11n,
    { stats: xingyunPlayer, skills: [] },
    [{ stats: dummyEnemy, skills: [] }, { stats: dummyEnemy, skills: [] }],
  )
  decideInitialActions(xingyunEnc)
  advanceCombatTo(xingyunEnc, 9.9)
  assert.equal(xingyunEnc.player.starfallTriggered, false)
  const xingyunAt10 = advanceCombatTo(xingyunEnc, 10.0)
  assert.equal(xingyunEnc.player.starfallTriggered, true)
  const starfallEvents = xingyunAt10.events.filter((e) => e.abilityId === EquipmentIds.StarfallCrown)
  assert.equal(starfallEvents.length, 2)
  assert.ok(Math.abs(starfallEvents[0].damage - categoryResistanceDamage(250, 0)) < 1e-6)
  assert.equal(xingyunEnc.enemies[0].buffStacks('buff.ranhun'), 25)
  assert.equal(xingyunEnc.enemies[1].buffStacks('buff.ranhun'), 25)
  const xingyunAfter = advanceCombatTo(xingyunEnc, 25.0)
  assert.equal(xingyunAfter.events.filter((e) => e.abilityId === EquipmentIds.StarfallCrown).length, 0)

  // 5. 青冥剑意：开战获得 2 层剑意，首次直伤后散去
  const qingmingPlayer = createCombatantStats(10_000, 100, 0, 1.0, 10_000, 0, CombatDamageKind.Physical, {
    critical: 20,
    equipmentPassives: EquipmentPassives.QingmingJianyi,
  })
  const qingmingEnc = CombatEncounterState.create(
    'ts-qingming',
    9n,
    { stats: qingmingPlayer, skills: [] },
    [{ stats: dummyEnemy, skills: [] }],
  )
  decideInitialActions(qingmingEnc)
  assert.equal(qingmingEnc.player.buffStacks('buff.jianyi'), 2)
  assert.ok(Math.abs(qingmingEnc.player.effectiveStats.attackPower - 160) < 1e-6)
  advanceCombatTo(qingmingEnc, 1.0)
  assert.equal(qingmingEnc.player.buffStacks('buff.jianyi'), 0)

  // 6. 玄枢衍法：每次完成主动术法神通施放后叠 1 层天枢（最高 10 层，每层 +5% 技能增幅，满层 +50%；普攻与武学不叠层）
  const spellBolt = {
    id: 'ability.test-xuanshu-bolt',
    category: 'spell',
    effectType: 'damage',
    damageRatio: 1.0,
    castMilliseconds: 1000,
    cooldownMilliseconds: 0,
    targetType: 'targetEnemy',
    element: 'water',
  }
  const xuanshuPlayer = createCombatantStats(10_000, 100, 0, 100, 10_000, 0, CombatDamageKind.Spell, {
    spellAttack: 100,
    equipmentPassives: EquipmentPassives.XuanshuYanfa,
  })
  const xuanshuEnc = CombatEncounterState.createAllied(
    'ts-xuanshu',
    13n,
    [{ stats: xuanshuPlayer, skills: [{ ability: spellBolt, level: 1, triggers: [] }] }],
    0,
    [{ stats: dummyEnemy, skills: [] }],
  )
  decideInitialActions(xuanshuEnc)
  const cast1 = advanceCombatTo(xuanshuEnc, 1.0)
  const hit1 = cast1.events.find((e) => e.abilityId === 'ability.test-xuanshu-bolt')
  assert.ok(hit1 && Math.abs(hit1.damage - categoryResistanceDamage(100, 0)) < 1e-6)
  assert.equal(xuanshuEnc.player.buffStacks('buff.tianshu'), 1)
  assert.ok(Math.abs(xuanshuEnc.player.effectiveStats.skillBonusPoints - 5) < 1e-6)

  const cast2 = advanceCombatTo(xuanshuEnc, 2.0)
  const hit2 = cast2.events.find((e) => e.abilityId === 'ability.test-xuanshu-bolt')
  assert.ok(hit2 && Math.abs(hit2.damage - categoryResistanceDamage(105, 0)) < 1e-6)
  assert.equal(xuanshuEnc.player.buffStacks('buff.tianshu'), 2)

  // 连续施放到第 12 发：层数严格封顶 10 层（+50% 技能增幅 -> 威力 150）
  const castTail = advanceCombatTo(xuanshuEnc, 12.0)
  assert.equal(xuanshuEnc.player.buffStacks('buff.tianshu'), 10)
  assert.ok(Math.abs(xuanshuEnc.player.effectiveStats.skillBonusPoints - 50) < 1e-6)
  const lastHit = castTail.events.filter((e) => e.abilityId === 'ability.test-xuanshu-bolt').at(-1)
  assert.ok(lastHit && Math.abs(lastHit.damage - categoryResistanceDamage(150, 0)) < 1e-6)
})

test('直伤符箓接入纯命中闪避检定：与服务端通道26同构、不受破招化解影响、未命中仍耗符并输出闪避日志', async () => {
  const { rollTalismanHit } = await import('./combatEngine.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const { activateInstantConsumables } = await import('./resourceBoundaries.ts')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())

  // 1. 纯命中/闪避公式：0 闪避必中；不受破招/化解影响；受战斗经验对抗修正影响
  const lowAccStats = createCombatantStats(2000, 10, 0, 100, 50, 0, CombatDamageKind.Physical, {
    breakPower: 0,
    combatExperience: 100,
  })
  const midEvaStats = createCombatantStats(2000, 10, 0, 100, 0, 150, CombatDamageKind.Physical, {
    parryResolve: 0,
    combatExperience: 100,
  })
  const probe1 = CombatEncounterState.create('ts-probe-1', 1n, { stats: lowAccStats, skills: [] }, [
    { stats: createCombatantStats(2000, 10, 0, 100, 0, 0, CombatDamageKind.Physical), skills: [] },
    { stats: midEvaStats, skills: [] },
  ])
  const probe2 = CombatEncounterState.create(
    'ts-probe-2',
    1n,
    { stats: { ...lowAccStats, breakPower: 100_000 }, skills: [] },
    [{ stats: { ...midEvaStats, parryResolve: 100_000 }, skills: [] }],
  )
  const probe3 = CombatEncounterState.create(
    'ts-probe-3',
    1n,
    { stats: { ...lowAccStats, combatExperience: 1000 }, skills: [] },
    [{ stats: midEvaStats, skills: [] }],
  )
  const lowAccCaster = probe1.player
  const zeroEvaTarget = probe1.enemies[0]
  const midEvaTarget = probe1.enemies[1]
  const highBreakCaster = probe2.player
  const highParryTarget = probe2.enemies[0]
  const highExpCaster = probe3.player

  let hitsNormal = 0
  let hitsHighExp = 0
  for (let i = 0; i < 200; i++) {
    assert.equal(rollTalismanHit(12345n, 0n, i, lowAccCaster, zeroEvaTarget), true)
    const h = rollTalismanHit(12345n, 0n, i, lowAccCaster, midEvaTarget)
    assert.equal(h, rollTalismanHit(12345n, 0n, i, highBreakCaster, highParryTarget))
    if (h) hitsNormal++
    if (rollTalismanHit(12345n, 0n, i, highExpCaster, midEvaTarget)) hitsHighExp++
  }
  assert.ok(hitsNormal > 0 && hitsNormal < 200)
  assert.ok(hitsHighExp > hitsNormal, `战斗经验占优应提高命中次数: highExp=${hitsHighExp}, normal=${hitsNormal}`)

  // 2. 单人战斗消耗品结算：超高闪避目标闪避雷击符，仍扣符/扣蓝/进冷却并记录闪避日志，定神符仍生效
  const { AssetWallet, CombatExpeditionPhase, SimEventTail, buildStartTicks, createSimPlayerRuntime } = await import('./simulationState.ts')
  const { restoreToState } = await import('./attributeResolver.ts')
  const profile = createDefaultProfile(liveCatalog)
  profile.displayName = '测试修士'
  profile.realmLevel = 10
  profile.maxHitpoints = 5000
  profile.hitpoints = 5000
  profile.maxManapoints = 1000
  profile.manapoints = 1000
  profile.combatAutoUseSlots = [
    {
      actionType: 'combat',
      slotIndex: 0,
      itemId: 'item.leiji-talisman',
      quantity: 1,
      enabled: true,
      cooldownUntilUnixSeconds: 0,
      remainingDurationSeconds: 0,
      group: 'general',
    },
    {
      actionType: 'combat',
      slotIndex: 1,
      itemId: 'item.dingshen-talisman',
      quantity: 1,
      enabled: true,
      cooldownUntilUnixSeconds: 0,
      remainingDurationSeconds: 0,
      group: 'general',
    },
  ]
  const nowSec = 1000
  const atTicks = buildStartTicks(nowSec)
  const playerState = restoreToState(
    profile,
    0,
    'node.start',
    { nodeId: 'node.start', buildings: [], effects: { combatHitpointRegen: 0, combatManapointRegen: 0, combatDamageReductionRatio: 0, monsterWeakenRatio: 0 }, usages: [] },
    liveCatalog,
    nowSec,
  )
  playerState.lastSimulatedAtTicks = atTicks
  playerState.hitpoints = 5000
  playerState.maxHitpoints = 5000
  playerState.manapoints = playerState.maxManapoints
  const casterStats = createCombatantStats(5000, 100, 0, 100, 0, 0, CombatDamageKind.Physical, {
    spellAttack: 120,
    maxManapoints: playerState.maxManapoints,
  })
  const superEvadeEnemy = createCombatantStats(20_000, 10, 0, 100, 0, 1_000_000_000, CombatDamageKind.Physical)
  const combatActionId = [...liveCatalog.actions.keys()][0]
  const sampleMonsterId = [...liveCatalog.monsters.keys()][0]
  const battle = CombatEncounterState.create('ts-talisman-evade', 77n, { stats: casterStats, skills: [] }, [
    { stats: superEvadeEnemy, skills: [], definitionId: sampleMonsterId },
  ])
  const player = createSimPlayerRuntime(playerState)
  player.actions.push({
    id: 'act-1',
    actionId: combatActionId,
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: 1,
    completedRepeats: 0,
    progressSeconds: 0,
    participation: null,
    expedition: {
      encounterId: 'ts-talisman-evade',
      phase: CombatExpeditionPhase.Combat,
      seed: 77n,
      playerAttackCount: 0,
      battleElapsedSeconds: 0,
      playerState: CombatEncounterState.snapshot(battle.player),
      enemies: [{ enemyId: sampleMonsterId, state: CombatEncounterState.snapshot(battle.enemies[0]) }],
    },
  })
  const wallet = new AssetWallet(player.playerId)
  wallet.apply('item.leiji-talisman', 1)
  wallet.apply('item.dingshen-talisman', 1)
  const eventTail = new SimEventTail()
  // 窗口内倒地时快照仍有气血，复活时快照仍为零；两次均须以实时战斗态为准。
  battle.player.hitpoints = 0
  assert.deepEqual(activateInstantConsumables(player, liveCatalog, wallet, atTicks, eventTail, null, battle), [])
  battle.player.hitpoints = casterStats.maxHitpoints
  player.state.hitpoints = 0
  battle.player.fabao = { ...player.state.fabao, fabaoItemId: 'item.fabao-fantianyin' }
  battle.player.fabaoPaidMana = 9900
  const beforeMana = battle.player.manapoints
  const deltas = activateInstantConsumables(player, liveCatalog, wallet, atTicks, eventTail, null, battle)
  assert.ok(battle.player.shield > 0)
  assert.ok(Math.abs(battle.player.shield - (beforeMana - battle.player.manapoints) * 1.5 * 9900 / 14900) < 1e-9)
  assert.equal(deltas.length, 2)
  assert.equal(battle.enemies[0].hitpoints, 20_000)
  assert.ok(eventTail.view.some((e) => e.message.includes('雷击符') && e.message.includes('被目标闪避')))
  assert.ok(player.state.autoUseSlots[0].cooldownUntilUnixSeconds > nowSec)
  assert.equal(battle.enemies[0].buffStacks('buff.mabi'), 5)
})

test('瞬间回复丹药模拟：三档倍率加载、战时有效自动回复叠加回血 Buff 与治疗加成乘区同构', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const huiyuan = liveCatalog.items.get('item.huiyuan-powder')
  const xumai = liveCatalog.items.get('item.xumai-balm')
  const dahuan = liveCatalog.items.get('item.dahuan-pill')
  assert.equal(huiyuan?.consumable?.hitpointRestoreRegenRatio, 3)
  assert.equal(xumai?.consumable?.hitpointRestoreRegenRatio, 4)
  assert.equal(dahuan?.consumable?.hitpointRestoreRegenRatio, 5)
  assert.equal(huiyuan?.consumable?.cooldownSeconds, 60)
  assert.equal(huiyuan?.consumable?.triggers?.[0]?.condition, 'current-hp-percentage')
  assert.equal(huiyuan?.consumable?.triggers?.[0]?.value, 70)

  const stats = createCombatantStats(10_000, 100, 0, 1.0, 100, 0, CombatDamageKind.Physical, {
    hpRegen: 10,
    effects: { hpDrainPoints: 0, mpDrainPoints: 0, damageReflectPoints: 0, healingBonusPoints: 50, threatOnTakenPoints: 0 },
  })
  const unit = new CombatantState('player', stats, null)
  unit.setBuff({
    buffId: 'buff.zhixue',
    expiresAtSeconds: 30,
    stacks: 1,
    name: '止血散·回春',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.HpRegen, value: 36 },
      { channel: BuffEffectChannel.HpRegenPostRatio, value: 0.5 },
    ],
    statRatios: null,
    sourceUnitId: null,
  })
  // 有效自动回复 = (10 + 36) * 1.5 = 69；大还丹 500% = 345；治疗加成 +50 点（×1.5）= 517.5
  assert.ok(Math.abs(resolveEffectiveHpRegen(unit) - 69) < 1e-9)
  assert.ok(Math.abs(resolveConsumableHitpointRestore(0, 5, unit) - 517.5) < 1e-9)

  // 负向总回复下限截断为 0，吃药不会倒扣血
  unit.setBuff({
    buffId: 'buff.debuff',
    expiresAtSeconds: 30,
    stacks: 1,
    name: '重伤',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.HpRegen, value: -1000 }],
    statRatios: null,
    sourceUnitId: null,
  })
  assert.equal(resolveEffectiveHpRegen(unit), 0)
  assert.equal(resolveConsumableHitpointRestore(0, 5, unit), 0)
})

test('行动速度仅影响战斗内读条，不渗入寻怪速度；水灵根独立缩短波间寻怪时长', async () => {
  const { resolveAttributesCore } = await import('./attributeResolver.ts')
  const { createCombatSearchState } = await import('./combatActionRules.ts')
  const { CombatExpeditionPhase } = await import('./simulationState.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const currentCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())

  const roots = {
    staminaExp: 0, meridiansExp: 0, attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0,
  }
  const equipmentSlots = [{ itemId: 'equipment.fentian-greaves', enhancementLevel: 0 }]
  const abilitySlots = [{ abilityId: 'ability.feiyan-gong', level: 1 }]
  const withActionSpeed = resolveAttributesCore(
    1,
    ['equipment.fentian-greaves'],
    equipmentSlots,
    abilitySlots,
    null,
    roots,
    [],
    currentCatalog,
    null,
    null,
    null,
    { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
  )
  assert.ok(Math.abs(withActionSpeed.actionSpeedPoints - 13.75) < 1e-9)
  assert.equal(withActionSpeed.searchSpeedPoints, 0)

  const withWater = resolveAttributesCore(
    1,
    ['equipment.fentian-greaves'],
    equipmentSlots,
    abilitySlots,
    null,
    roots,
    [],
    currentCatalog,
    null,
    null,
    null,
    { metal: 0, wood: 0, water: 100, fire: 0, earth: 0 },
  )
  assert.ok(Math.abs(withWater.actionSpeedPoints - 13.75) < 1e-9)
  assert.equal(withWater.searchSpeedPoints, 20)

  const encounter = [...currentCatalog.combatEncounters.values()].find(e => !currentCatalog.dungeons.has(e.id))
  assert.ok(encounter)
  const fakePlayer = (attrs) => ({
    playerId: 'p1',
    state: { hitpoints: 100, manapoints: 50 },
    resolveAttributes: () => attrs,
  })
  const searchNoWater = createCombatSearchState(
    fakePlayer(withActionSpeed), encounter, CombatExpeditionPhase.Search, currentCatalog, 1, null, 2,
  )
  assert.ok(Math.abs(searchNoWater.phaseDurationSeconds - encounter.respawnSeconds) < 1e-9)

  const searchWithWater = createCombatSearchState(
    fakePlayer(withWater), encounter, CombatExpeditionPhase.Search, currentCatalog, 1, null, 2,
  )
  assert.ok(Math.abs(searchWithWater.phaseDurationSeconds - encounter.respawnSeconds / 1.2) < 1e-9)
})

test('模拟器 v77/v78 对齐：channelingAttackedBuffs 复数数组、纯比例治疗跳过 Buff 派生、触发器严格校验与来源字典序导出', async () => {
  const { validateTrigger, validateAbility } = await import('./validator.ts')
  const { SimBattleReport } = await import('./simulationState.ts')

  // 1. 数值比较符缺失 value 或非数字时必须抛错
  assert.throws(() => validateTrigger({
    dependency: 'self',
    condition: 'hp-percent',
    comparator: 'less-than-equal',
  }))

  // 2. 耐久消耗品（如阵盘）不可配置 consumableTriggers，且总数上限 64
  const durableItem = [...catalog.items.values()].find(it => it.category === 'consumable' && it.consumable?.durable)
  if (durableItem) {
    const profile = createDefaultProfile(catalog)
    profile.consumableTriggers = { [durableItem.id]: [] }
    assert.throws(() => validateMember(profile, 0, catalog))
  }

  // 3. channelingAttackedBuffs 复数数组与纯比例治疗跳过后续 Buff 派生
  const customRaw = structuredClone(catalogJson)
  customRaw.abilities['ability.test-ratio-heal'] = {
    id: 'ability.test-ratio-heal',
    name: '比例灵疗',
    discipline: 'spell',
    category: 'spell',
    element: 'wood',
    targetType: 'self',
    healingRatio: 0.5,
    cooldownMilliseconds: 5000,
    buff: { buffId: 'buff.should-not-derive', name: '误派生', durationSeconds: 5 },
    channelingAttackedBuffs: [
      { buffId: 'buff.chan-a', name: '吟唱甲', durationSeconds: 4 },
      { buffId: 'buff.chan-b', name: '吟唱乙', durationSeconds: 4 },
    ],
  }
  validateAbility(customRaw.abilities['ability.test-ratio-heal'])
  const customCatalog = buildGameDataCatalog(customRaw)
  assert.equal(customCatalog.triggerBuffIds.has('buff.chan-a'), true)
  assert.equal(customCatalog.triggerBuffIds.has('buff.chan-b'), true)
  assert.equal(customCatalog.triggerBuffIds.has('buff.should-not-derive'), false)

  // 4. combatStats 导出：空表为 undefined，非空按 compareOrdinal 严格字典序排列
  const acc = new SimBattleReport('inst-1', 'combat.test', '讨伐')
  acc.combatStats.register('player', '道友')
  acc.combatStats.recordHitKey('player', 'monster:enemy.a', CombatDamageKind.Spell, 30, 0, CombatElement.Fire, 'item.z-talisman')
  acc.combatStats.recordHitKey('player', 'monster:enemy.a', CombatDamageKind.Physical, 10, 0, CombatElement.None, '$basic')
  acc.combatStats.recordHitKey('player', 'monster:enemy.a', CombatDamageKind.Spell, 20, 0, CombatElement.Wood, 'ability.a-bolt')
  acc.combatStats.recordHealingKey('player', '道友', false, 15, 'trait.xueqihuadun')
  acc.combatStats.recordHealingKey('player', '道友', false, 8, '$drain')
  const dtos = acc.toCombatStatDtos()
  const selfDto = dtos.find(d => d.unitKey === 'player')
  const foeDto = dtos.find(d => d.unitKey === 'monster:enemy.a')
  assert.deepEqual(selfDto.damageSources.map(s => s.sourceKey), ['$basic', 'ability.a-bolt', 'item.z-talisman'])
  assert.deepEqual(selfDto.healingSources.map(s => s.sourceKey), ['$drain', 'trait.xueqihuadun'])
  assert.equal(foeDto.damageSources, undefined)
  assert.equal(foeDto.healingSources, undefined)
})

test('技能灵力消耗系数化：前后端动态推导与美化取整逐位一致（TASK-20261206-03）', () => {
  assert.equal(roundGameNumber(0), 0)
  assert.equal(roundGameNumber(3.78), 4)
  assert.equal(roundGameNumber(4.5), 5)
  assert.equal(roundGameNumber(8.8), 9)
  assert.equal(roundGameNumber(184.1), 184)
  assert.equal(roundGameNumber(556.4), 556)
  assert.equal(roundGameNumber(999.5), 1000)
  assert.equal(roundGameNumber(1005), 1010)
  assert.equal(roundGameNumber(1191.1), 1190)
  assert.equal(roundGameNumber(47875.9), 47900)
  assert.equal(roundGameNumber(211033.5), 211000)
  assert.equal(roundGameNumber(5970315790000), 5970000000000)

  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const expectedCosts = {
    'ability.palm-lightning': 6,
    'ability.heavy-slash': 16,
    'ability.ganlu': 31,
    'ability.blazing-blast': 17,
    'ability.taunt': 34,
    'ability.chain-strike': 17,
    'ability.gangqi-huti': 106,
    'ability.tide': 22,
    'ability.sui-gang': 0,
    'ability.lightning-attraction': 48,
    'ability.benglie': 0,
    'ability.qingping-melody': 71,
    'ability.pozhen-melody': 142,
    'ability.heavy-clouds': 55,
    'ability.star-piercer': 260,
    'ability.zhuoxin': 119,
    'ability.huoyan-fengbao': 304,
    'ability.pojun': 228,
    'ability.tianlei-po': 171,
    'ability.yueqian': 428,
    'ability.shangui-yao': 599,
    'ability.tiangang-duanyue': 855,
    'ability.zhanyu': 123,
    'ability.shunshan': 369,
    'ability.zhuiyue': 1170,
    'ability.jinghong': 528,
    'ability.huanxisha': 1780,
    'ability.fuyue': 1140,
    'ability.guixu': 1270,
    'ability.jingzhe': 845,
    'ability.leijie': 13800,
    'ability.yuhuo-zhiwang': 6900,
    'ability.shuangji-yin': 1380,
    'ability.shuangji-yang': 1380,
  }
  for (const [id, cost] of Object.entries(expectedCosts)) {
    assert.equal(liveCatalog.abilities.get(id)?.manaCost, cost, `${id} 动态灵力消耗应为 ${cost}`)
  }
})

test('战内消耗品改写气血后同步重算碎罡·罡锋派生层数（热战斗态与冷快照态一致）', () => {
  const playerStats = createCombatantStats(1000, 100, 0, 2.0)
  const enemyStats = createCombatantStats(5000, 10, 0, 2.0)
  const liveBattle = CombatEncounterState.create(
    'sim-suigang-consumable',
    13n,
    { stats: playerStats, skills: [] },
    [{ stats: enemyStats, skills: [] }],
  )
  const gangFeng = {
    buffId: 'buff.gang-feng',
    expiresAtSeconds: 20,
    stacks: 0,
    name: '罡锋',
    resetOnWave: true,
    missingHitpointsPerStack: 5,
    effects: [
      { channel: BuffEffectChannel.Accuracy, value: 1 },
      { channel: BuffEffectChannel.Critical, value: 1 },
    ],
    statRatios: null,
    sourceUnitId: 'player',
  }
  liveBattle.player.setBuff(gangFeng)

  const mockPlayer = {
    state: {
      hitpoints: 750,
      maxHitpoints: 1000,
      manapoints: 100,
      maxManapoints: 100,
    },
  }
  const mockAction = { expedition: null }

  syncConsumableResourcesToBattle(mockPlayer, mockAction, liveBattle)
  assert.equal(liveBattle.player.buffStacks('buff.gang-feng'), 50)

  mockPlayer.state.hitpoints = 900
  syncConsumableResourcesToBattle(mockPlayer, mockAction, liveBattle)
  assert.equal(liveBattle.player.buffStacks('buff.gang-feng'), 20)

  const coldAction = {
    expedition: {
      phase: CombatExpeditionPhase.Combat,
      outcome: CombatOutcome.Running,
      playerHitpoints: 900,
      playerManapoints: 100,
      playerState: {
        hitpoints: 900,
        manapoints: 100,
        buffs: [{ ...gangFeng, stacks: 20 }],
      },
    },
  }
  mockPlayer.state.hitpoints = 600
  syncConsumableResourcesToBattle(mockPlayer, coldAction, null)
  assert.equal(coldAction.expedition.playerState.buffs[0].stacks, 80)
  assert.equal(syncDerivedBuffStacks([gangFeng], 1000, 1000)[0].stacks, 0)
})

test('第22轮回归：真实 Unix 秒 1796638769 整毫秒跨越、亚 tick 持续消耗品不跳窗与组队符法·疾唤醒对齐', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const realUnix = 1_796_638_769
  const baseTicks = ticksFromUnixSeconds(realUnix)

  // 1. secondsUntilUnixBoundary：在 ~1.79e9 真实 Unix 秒（double ULP ≈ 2.38e-7s）及亚毫秒偏移下，
  //    单步 addSecondsExactTicks 必须一步跨越至首个 ticksToUnixSeconds >= targetUnix 的整毫秒刻度。
  const probeOffsets = [0.001, 0.003, 0.017, 0.125, 0.501, 1.001, 12.345, 35.294117647058826, 46.15384615384615]
  for (const subTickJitter of [0n, 3_700n, 9_999n]) {
    const nowTicks = baseTicks + subTickJitter
    const nowUnix = ticksToUnixSeconds(nowTicks)
    for (const offset of probeOffsets) {
      const targetUnix = realUnix + offset
      const step = secondsUntilUnixBoundary(nowTicks, nowUnix, targetUnix)
      assert.ok(step > 0, `offset=${offset} 步长必须严格为正`)
      const landedTicks = addSecondsExactTicks(nowTicks, step)
      assert.ok(landedTicks > nowTicks)
      assert.ok(
        ticksToUnixSeconds(landedTicks) >= targetUnix,
        `单步推进后 Unix 秒 ${ticksToUnixSeconds(landedTicks)} 必须 >= ${targetUnix}`,
      )
      assert.ok(
        ticksToUnixSeconds(landedTicks - TICKS_PER_MILLISECOND) < targetUnix,
        '前一整毫秒必须严格小于 targetUnix（绝不多跨整毫秒，也无 ULP 双步分裂）',
      )
    }
  }

  // 2. 单人活跃战斗亚半 tick（4e-8s = 0.4 tick）持续阵盘尾差：
  //    严禁误跳穿至 computeTargetTicks（20s），必须在首 tick（+100ns）耗尽归零并立即续充下一块阵盘。
  const nodes = listCombatNodeIds(liveCatalog)
  const nodeId = nodes.includes('node.yunxi-village') ? 'node.yunxi-village' : nodes[0]
  const nodeDef = liveCatalog.worldNodes.get(nodeId)
  const actionDef = Array.from(liveCatalog.actions.values()).find(
    def =>
      def.combatEncounterId &&
      !liveCatalog.dungeons.has(def.combatEncounterId) &&
      (!def.allowedNodeIds?.length || def.allowedNodeIds.includes(nodeId)) &&
      (!def.excludedNodeIds?.length || !def.excludedNodeIds.includes(nodeId)),
  )
  assert.ok(actionDef && nodeDef && nodeDef.encounterIds.length > 0, `节点 ${nodeId} 应存在可用野外讨伐行动`)
  const encounter = liveCatalog.encounters.get(nodeDef.encounterIds[0]) ?? liveCatalog.encounters.get(actionDef.combatEncounterId)

  const { restoreToState } = await import('./attributeResolver.ts')
  const soloProfile = createDefaultProfile(liveCatalog)
  soloProfile.displayName = '亚Tick阵修'
  soloProfile.realmLevel = 30
  soloProfile.hitpoints = 8000
  soloProfile.maxHitpoints = 8000
  soloProfile.manapoints = 3000
  soloProfile.maxManapoints = 3000
  soloProfile.combatAutoUseSlots = [
    {
      actionType: 'combat',
      slotIndex: 0,
      itemId: 'item.pojun-formation-disk',
      quantity: 2,
      enabled: true,
      remainingDurationSeconds: 0,
      cooldownUntilUnixSeconds: 0,
      group: 'general',
    },
  ]
  const soloState = restoreToState(
    soloProfile,
    0,
    nodeId,
    {
      nodeId,
      buildings: [],
      effects: {
        combatHitpointRegen: 0,
        combatManapointRegen: 0,
        combatDamageReductionRatio: 0,
        monsterWeakenRatio: 0,
      },
      usages: [],
    },
    liveCatalog,
    realUnix,
  )
  soloState.lastSimulatedAtTicks = baseTicks
  soloState.hitpoints = 8000
  soloState.maxHitpoints = 8000
  soloState.manapoints = 3000
  soloState.maxManapoints = 3000
  const soloPlayer = createSimPlayerRuntime(soloState)
  const soloAction = {
    id: 'sim:solo:subtick-disk',
    actionId: actionDef.id,
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: -1,
    completedRepeats: 0,
    progressSeconds: 0,
    status: ActionQueueStatus.Running,
    expedition: null,
    participation: null,
  }
  soloPlayer.actions.push(soloAction)
  soloPlayer.ensureActionReport(soloAction.id, actionDef.id, actionDef.name)
  soloAction.expedition = createCombatSearchState(
    soloPlayer,
    encounter,
    CombatExpeditionPhase.InitialSearch,
    liveCatalog,
    0,
    20261207n,
  )

  // 先推进跨过寻怪进入活跃战斗（首块阵盘已激活），再将剩余持续时长压到 4e-8s（0.4 tick）。
  const enterCombatTicks = addSecondsExactTicks(baseTicks, soloAction.expedition.phaseDurationSeconds + 0.1)
  const warmupRes = advanceSimulationTo(
    soloPlayer,
    enterCombatTicks,
    liveCatalog,
    new Map([['item.pojun-formation-disk\0', 3]]),
  )
  assert.equal(soloAction.expedition.phase, CombatExpeditionPhase.Combat)
  const remainAfterWarmup =
    3 + (warmupRes.assetDeltas.find(d => d.itemId === 'item.pojun-formation-disk')?.quantity ?? 0)
  assert.equal(remainAfterWarmup, 2, '进入战斗时应先消耗第 1 块阵盘')

  soloPlayer.state.autoUseSlots[0] = {
    ...soloPlayer.state.autoUseSlots[0],
    remainingDurationSeconds: 4e-8,
  }
  if (soloAction.expedition.playerState?.buffs) {
    soloAction.expedition.playerState.buffs = soloAction.expedition.playerState.buffs.map(b =>
      b.buffId === 'formation.pojun' ? { ...b, expiresAtSeconds: 4e-8 } : b,
    )
  }

  const subTickRes = advanceSimulationTo(
    soloPlayer,
    enterCombatTicks + 20n * TICKS_PER_SECOND,
    liveCatalog,
    new Map([['item.pojun-formation-disk\0', remainAfterWarmup]]),
  )
  const depletedEvt = subTickRes.events.find(e => e.code === 'auto-use.depleted')
  assert.ok(depletedEvt, '亚半 tick 剩余时长必须在窗口首 tick 触发耗尽归零事件，不得跳穿 20s 窗口')
  assert.equal(
    depletedEvt.atTicks,
    enterCombatTicks + 1n,
    '4e-8s 剩余时长应精确在 enterCombatTicks + 1 tick 处归零耗尽',
  )
  const diskDelta = subTickRes.assetDeltas.find(d => d.itemId === 'item.pojun-formation-disk')?.quantity ?? 0
  assert.ok(diskDelta <= -1, '首 tick 耗尽后应立即续充消耗下一块阵盘，不得断档')

  // 3. 组队「符法·疾」Lv.7 非线性小数冷却 + 真实 Unix 秒 1796638769：验证无空转超限且正常多次触发符箓
  const makeFufajiMember = name => {
    const p = createDefaultProfile(liveCatalog)
    p.displayName = name
    p.realmLevel = 28
    p.maxHitpoints = 12_000
    p.hitpoints = 12_000
    p.maxManapoints = 12_000
    p.manapoints = 12_000
    p.traitIds = ['trait.fufatianming', 'trait.fufaji']
    p.unlockedTraits = [
      { id: 'trait.fufatianming', level: 1, exp: 0 },
      { id: 'trait.fufaji', level: 7, exp: 0 },
    ]
    p.abilitySlots = [
      { abilityId: null, level: 1 },
      { abilityId: 'item.jian-talisman', level: 1 },
      { abilityId: null, level: 1 },
      { abilityId: null, level: 1 },
      { abilityId: null, level: 1 },
    ]
    p.combatAutoUseSlots = [
      {
        actionType: 'combat',
        slotIndex: 0,
        itemId: 'item.shenxing-talisman',
        quantity: 30,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'general',
      },
    ]
    p.assets = [
      { itemId: 'item.jian-talisman', variant: '', quantity: 30 },
      { itemId: 'item.shenxing-talisman', variant: '', quantity: 30 },
    ]
    return p
  }
  const partyRes = runSimulation(
    {
      formatVersion: 1,
      nodeId,
      difficulty: 0,
      durationSeconds: 120,
      seed: '20261207',
      members: [makeFufajiMember('疾符甲'), makeFufajiMember('疾符乙')],
      environment: {
        formatVersion: 1,
        gameDataFingerprint: liveCatalog.fingerprint,
        capturedAtUnixSeconds: realUnix,
        nodes: [
          {
            nodeId,
            buildings: [],
            effects: {
              combatHitpointRegen: 0,
              combatManapointRegen: 300,
              combatDamageReductionRatio: 0,
              monsterWeakenRatio: 0,
            },
            usages: [],
          },
        ],
      },
    },
    liveCatalog,
  )
  assert.ok(
    partyRes.members[0].itemsLost.some(x => x.itemId === 'item.jian-talisman' && x.quantity >= 2),
    '真实 Unix 秒 1796638769 下组队符法·疾小数冷却应平滑整毫秒唤醒并多次触发血剑符',
  )
  assert.ok(
    partyRes.members[1].itemsLost.some(x => x.itemId === 'item.shenxing-talisman' && x.quantity >= 1),
    '组队自动消耗品槽神行符应在真实 Unix 秒下正常触发',
  )
})

test('第23轮回归：战外 Buff 窗口终点清理、互斥特质校验、SimultaneousCombatWave 延迟自疗防覆写与窗口终点吃药', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const { findMutuallyExclusiveTraitPair } = await import('./rules.ts')
  const { SimultaneousCombatWave } = await import('./simultaneousWave.ts')
  const { restoreToState } = await import('./attributeResolver.ts')

  // 1) 互斥特质检测与预演档案校验拦截（流水线 vs 慢工出细活）
  assert.deepEqual(
    findMutuallyExclusiveTraitPair(['trait.liushuixian', 'trait.manggongchuxihuo']),
    ['trait.liushuixian', 'trait.manggongchuxihuo'],
  )
  assert.equal(findMutuallyExclusiveTraitPair(['trait.liushuixian', 'trait.wenguzhixin']), null)
  const badProfile = createDefaultProfile(liveCatalog)
  badProfile.traitIds = ['trait.liushuixian', 'trait.manggongchuxihuo']
  badProfile.unlockedTraits = [
    { id: 'trait.liushuixian', level: 1, exp: 0 },
    { id: 'trait.manggongchuxihuo', level: 1, exp: 0 },
  ]
  assert.throws(
    () => validateMember(badProfile, 0, liveCatalog),
    /互斥/,
    '同时携带流水线与慢工出细活的预演档案必须被 validator 拦截',
  )

  // 2) 战外 Buff 在单步模拟窗口终点整毫秒到期时当场清理（无需等下一拍）
  const baseUnix = 1_796_638_800
  const baseTicks = ticksFromUnixSeconds(baseUnix)
  const buffProfile = createDefaultProfile(liveCatalog)
  const nodes = listCombatNodeIds(liveCatalog)
  const nodeId = nodes.includes('node.yunxi-village') ? 'node.yunxi-village' : nodes[0]
  const buffState = restoreToState(
    buffProfile,
    0,
    nodeId,
    {
      nodeId,
      buildings: [],
      effects: {
        combatHitpointRegen: 0,
        combatManapointRegen: 0,
        combatDamageReductionRatio: 0,
        monsterWeakenRatio: 0,
      },
      usages: [],
    },
    liveCatalog,
    baseUnix,
  )
  buffState.lastSimulatedAtTicks = baseTicks
  buffState.buffs = [
    {
      buffId: 'buff.test-window-end',
      name: '终点测试增益',
      sourceItemId: 'item.test',
      stacks: 1,
      expiresAtUnixSeconds: baseUnix + 2.5,
      effects: [],
      statRatios: null,
    },
  ]
  const buffPlayer = createSimPlayerRuntime(buffState)
  const buffStep = advanceSimulationTo(
    buffPlayer,
    addSecondsExactTicks(baseTicks, 2.5),
    liveCatalog,
    new Map(),
  )
  assert.equal(buffPlayer.state.buffs.length, 0, '单步推进至整毫秒到期边界后战外 Buff 必须当场清理')
  assert.equal(buffStep.changed, true)

  // 3) SimultaneousCombatWave.commit：同波次 50->30 截断生效 + 30->0 满血衍生 HpDrain 自指幽灵帧防串改与剔除
  const baseStats = {
    maxHitpoints: 100,
    maxManapoints: 50,
    attackPower: 20,
    spellAttack: 10,
    defense: 5,
    magicResistance: 5,
    attackSpeed: 1,
    accuracy: 100,
    evasion: 0,
    critical: 0,
    criticalResistance: 0,
    criticalDamagePoints: 50,
    breakPower: 0,
    parry: 0,
    hpRegen: 0,
    mpRegen: 0,
    totalDamageBonusPoints: 0,
    damageReductionPoints: 0,
    skillCooldownSpeedPoints: 0,
    consumableCooldownSpeedPoints: 0,
    effects: {
      hpDrainPoints: 0,
      manaDrainPoints: 0,
      damageReflectPoints: 0,
      healingBonusPoints: 0,
      shieldStrengthPoints: 0,
      threatBonusPoints: 0,
      threatOnTakenPoints: 0,
      aoeDamageReductionPoints: 0,
      dotDamageBonusPoints: 0,
      dotDamageReductionPoints: 0,
      executeDamageBonusPoints: 0,
    },
    equipmentPassives: 0,
    traits: [],
    traitLevels: null,
  }
  const symEnc = CombatEncounterState.createSymmetric(
    'wave.heal.ts',
    20261208n,
    [{ stats: baseStats }],
    [{ stats: baseStats }],
  )
  const unitA = symEnc.sideA[0]
  const unitB = symEnc.sideB[0]
  unitA.hitpoints = 70
  const waveEvents = [
    {
      atSeconds: 1.0,
      attackerId: unitA.id,
      targetId: unitB.id,
      damage: 40,
      hit: true,
      damageKind: CombatDamageKind.Physical,
      targetHitpointsAfter: unitB.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: null,
      healing: 0,
      attackerManapointsAfter: null,
      targetManapointsAfter: null,
    },
    {
      atSeconds: 1.0,
      attackerId: unitA.id,
      targetId: unitA.id,
      damage: 0,
      hit: true,
      damageKind: CombatDamageKind.Physical,
      targetHitpointsAfter: unitA.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: null,
      healing: 50,
      attackerManapointsAfter: null,
      targetManapointsAfter: null,
    },
    {
      atSeconds: 1.0,
      attackerId: unitA.id,
      targetId: unitA.id,
      damage: 0,
      hit: true,
      damageKind: CombatDamageKind.Physical,
      targetHitpointsAfter: unitA.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: 'item.xuesha-formation-disk',
      healing: 30,
      attackerManapointsAfter: null,
      targetManapointsAfter: null,
    },
    {
      atSeconds: 1.0,
      attackerId: unitA.id,
      targetId: unitA.id,
      damage: 0,
      hit: true,
      damageKind: CombatDamageKind.Spell,
      targetHitpointsAfter: unitA.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: 'ability.heal-test',
      healing: 25,
      attackerManapointsAfter: null,
      targetManapointsAfter: null,
    },
  ]
  const wave = new SimultaneousCombatWave(0)
  wave.recordHeal(unitA, unitA, 50, '$drain', -1, 'hpDrain')
  wave.recordHeal(unitA, unitA, 30, 'item.xuesha-formation-disk', -1, 'hpDrain')
  wave.recordHeal(unitA, unitA, 25, 'ability.heal-test', 3, 'heal')
  wave.commit(symEnc, waveEvents)

  assert.equal(unitA.hitpoints, 100)
  assert.equal(waveEvents.length, 3, '满血 0 治疗 HpDrain 自指幽灵帧应被剔除，主动技能帧保留')
  assert.equal(waveEvents[1].healing, 30, '第一笔已截断生效的 30 治疗严禁被第二笔 30->0 覆写为 0')
  assert.equal(waveEvents[2].abilityId, 'ability.heal-test')
  assert.equal(waveEvents[2].healing, 0)
})

test('第24轮模拟器对称波次同构：满血 hpDrain 真实裁剪幽灵帧、grantAbilityBuff Phase1 快照顺序无关与同刻天罡断岳预清槽零残留', async () => {
  const { grantAbilityBuff } = await import('./combatEngine.ts')
  const { SimultaneousCombatWave } = await import('./simultaneousWave.ts')
  const { useAvatarStore } = await import('../../avatarStore.ts')

  // 1. 真实 advanceCombatTo 同刻波次：甲带吸血但乙被控制/0攻（甲始终满血），甲普攻触发 triggerHpDrain 的 0 治疗自指幽灵帧必须被裁剪
  const leechFighter = createCombatantStats(1_000, 100, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical, {
    effects: { hpDrainPoints: 25, mpDrainPoints: 0, damageReflectPoints: 0, healingBonusPoints: 0, threatOnTakenPoints: 0 },
  })
  const zeroAtkPeer = createCombatantStats(1_000, 0, 0, 1.0, 1_000_000, 0, CombatDamageKind.Physical)
  const drainEnc = CombatEncounterState.createSymmetric(
    'ts-wave-drain-prune',
    2n,
    [{ stats: leechFighter, skills: [] }],
    [{ stats: zeroAtkPeer, skills: [] }],
  )
  decideInitialActions(drainEnc)
  const drainStep = advanceCombatTo(drainEnc, 1.0)
  const ghostSelfDrain = drainStep.events.filter(
    (e) => e.attackerId === drainEnc.sideA[0].id && e.targetId === drainEnc.sideA[0].id && e.damage <= 0,
  )
  assert.equal(ghostSelfDrain.length, 0, '满血未损血单位在同刻波次内产生的 0 治疗 hpDrain 自指幽灵帧必须被真实裁剪')

  // 2. grantAbilityBuff Phase 1 波初快照求值：即使同一波次内施法者临时技能增幅在波末提交前被驱散，growth 与层数仍严格基于调用当刻波初快照
  const buffSpec = {
    buffId: 'buff.sha-li',
    name: '煞力',
    durationSeconds: 20,
    maxStacks: 99,
    attackPower: 1,
    resistancePerStack: 100,
    resistanceStackRatio: 1.0,
  }
  for (const seed of [2n, 3n]) {
    const enc = CombatEncounterState.createSymmetric(
      `ts-phase1-buff-${seed}`,
      seed,
      [{ stats: createCombatantStats(1_000, 50, 100, 1.0), skills: [] }],
      [{ stats: createCombatantStats(1_000, 50, 100, 1.0), skills: [] }],
    )
    enc.sideA[0].setBuff({
      buffId: 'buff.temp-skill-bonus',
      name: '临时神通增幅',
      expiresAtSeconds: 10,
      stacks: 1,
      resetOnWave: false,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.SkillBonusPoints, value: 100 }],
      statRatios: null,
      sourceUnitId: null,
    })
    const wave = new SimultaneousCombatWave(0)
    enc.activeWave = wave
    grantAbilityBuff(buffSpec, enc.sideA[0], enc.sideA[0], 1.0, 1.0, 'ability.snap', enc)
    // 模拟同波次后续动作在 wave.commit 执行 _buffOps 前驱散了施法者的临时技能增幅
    enc.sideA[0].removeBuffsWhere((b) => b.buffId === 'buff.temp-skill-bonus')
    enc.activeWave = null
    wave.commit(enc, [])
    assert.equal(enc.sideA[0].buffStacks('buff.sha-li'), 3, 'grantAbilityBuff 必须按 Phase 1 波初快照求值层数而非波末延迟态')
  }

  // 3. 同刻「天罡断岳」吟唱完成预清槽：奇偶种子下同刻普攻命中刚完成吟唱的目标均不得残留 buff.tiangang
  const tiangangAbility = {
    id: 'ability.tiangang-duanyue',
    category: 'martial',
    effectType: 'damage',
    damageRatio: 1.5,
    castMilliseconds: 2000,
    cooldownMilliseconds: 8000,
    targetType: 'targetEnemy',
    channelingAttackedBuff: {
      buffId: 'buff.tiangang',
      name: '天罡',
      durationSeconds: 10,
      maxStacks: 10,
      noLevelGrowth: true,
    },
  }
  for (const seed of [302n, 303n]) {
    const enc = CombatEncounterState.createSymmetric(
      `ts-tiangang-sym-${seed}`,
      seed,
      [{ stats: createCombatantStats(5_000, 120, 20, 2.0, 1_000_000, 0), skills: [] }],
      [{ stats: createCombatantStats(5_000, 120, 20, 2.0, 1_000_000, 0), skills: [{ ability: tiangangAbility, level: 1, triggers: [] }] }],
    )
    decideInitialActions(enc)
    advanceCombatTo(enc, 2.0)
    assert.equal(enc.sideB[0].buffStacks('buff.tiangang'), 0, `seed=${seed} 同刻吟唱完成不得因遍历顺序残留 buff.tiangang`)
  }

  // 4. useAvatarStore.reset 跨号清理已解锁付费道貌与选中态
  useAvatarStore.getState().setUnlockedAvatars(['default', 'male', 'gothic-lolita'])
  useAvatarStore.getState().setAvatarId('gothic-lolita')
  assert.equal(useAvatarStore.getState().avatarId, 'gothic-lolita')
  assert.equal(useAvatarStore.getState().isUnlocked('gothic-lolita'), true)
  useAvatarStore.getState().reset(true)
  assert.equal(useAvatarStore.getState().avatarId, 'default')
  assert.equal(useAvatarStore.getState().isUnlocked('gothic-lolita'), false)
})

test('第 26 轮模拟器灵根独立乘区同构：五系战斗百分比独立相乘、水灵根双回复维持外物乘区加算', async () => {
  const { hitpointRegenLadderMultiplier, resolveAttributesCore } = await import('./attributeResolver.ts')
  const { resolveWaterRegenRatio } = await import('./rules.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const armorId = 'equipment.yulin-armor'
  const roots = { staminaExp: 0, meridiansExp: 0, attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0 }
  const linggen = { metal: 0, wood: 0, water: 100, fire: 0, earth: 100 }

  const stats = resolveAttributesCore(
    30,
    [armorId],
    [{ itemId: armorId, enhancementLevel: 0 }],
    [],
    null,
    roots,
    [],
    live,
    null,
    null,
    null,
    linggen,
  )

  // 玉鳞甲：护甲固定 +24、百分比 +52%，土灵根 100 点护甲 +50% 走独立乘区（1.52 × 1.50 = 2.28x，而非旧加算 2.02x）
  const expectedArmor = (136 + 24) * 1.52 * 1.50
  const oldAdditiveArmor = (136 + 24) * (1 + 0.52 + 0.50)
  assert.ok(Math.abs(stats.armor - expectedArmor) < 1e-9)
  assert.ok(Math.abs(stats.armor - oldAdditiveArmor) > 1.0)

  // 水灵根 100 点双回复百分比仍留在外物 ratios 乘区与装备百分比加算（而非独立相乘）
  const regenEqId = 'equipment.test-water-regen-ring'
  const eqRegenFlat = 2
  const eqRegenRatio = 0.5
  live.rawEquipments.set(regenEqId, {
    id: regenEqId,
    slot: 'accessory',
    level: 30,
    flatStats: { hitpointRegen: eqRegenFlat },
    baseStatRatios: { hitpointRegen: eqRegenRatio },
  })
  const waterRegen = resolveWaterRegenRatio(100)
  const regenStats = resolveAttributesCore(
    30,
    [regenEqId],
    [{ itemId: regenEqId, enhancementLevel: 0 }],
    [],
    null,
    roots,
    [],
    live,
    null,
    null,
    null,
    linggen,
  )
  const baseHpRegen = live.baseAttributes.at(30).hpRegen
  const expectedHpRegen =
    (baseHpRegen + eqRegenFlat) * (1 + eqRegenRatio + waterRegen) * hitpointRegenLadderMultiplier(30)
  assert.ok(Math.abs(regenStats.hpRegen - expectedHpRegen) < 1e-9)
})

test('GA-FIX-20261212-35: 冷快照瞬发消耗品受击反制、参战快照过期Buff/空闲冷却/血蓝钳制与法攻负值/负再生清盾/血煞残血边界同构', async () => {
  const { AutoUseBar, BuffEffectChannel } = await import('./rules.ts')
  const { buildActionParticipantSnapshot } = await import('./partySessionEngine.ts')
  const { activateInstantConsumables } = await import('./resourceBoundaries.ts')
  const {
    ActionQueueStatus,
    AssetWallet,
    CombatExpeditionPhase,
    SimEventTail,
    SimPlayerRuntime,
      assetKeyString,
  } = await import('./simulationState.ts')
  const { ticksFromUnixSeconds } = await import('./math.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())

  // 1. effectiveStats.spellAttack 必须与 attackPower 对齐钳制到 >= 0
  const unitStats = createCombatantStats(500, 20, 10, 2.0, 100, 0, CombatDamageKind.Spell, {
    spellAttack: 30,
  })
  const debuffedCaster = new CombatantState('player', unitStats)
  debuffedCaster.addBuff({
    buffId: 'buff.test-neg-ap',
    expiresAtSeconds: 60,
    stacks: 1,
    name: '蚀灵',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.SpellAttackPower, value: -120 }],
    statRatios: null,
    sourceUnitId: null,
  })
  assert.equal(debuffedCaster.effectiveStats.spellAttack, 0)

  // 2. 5s 周期负再生致死必须清空残余护盾，且血煞阵在 < 1 HP 时不得反向抬血到 1
  const lowHpStats = createCombatantStats(1000, 10, 0, 100, 100, 0, CombatDamageKind.Physical, {
    hpRegen: 0,
    mpRegen: 0,
  })
  const dummyStats = createCombatantStats(10_000, 0, 0, 100, 0, 0, CombatDamageKind.Physical, {
    hpRegen: 0,
    mpRegen: 0,
  })
  const xueshaLowEnc = CombatEncounterState.create('xuesha-sub1-hp', 1n, { stats: lowHpStats, skills: [] }, [{ stats: dummyStats, skills: [] }])
  xueshaLowEnc.player.hitpoints = 0.4
  xueshaLowEnc.player.addBuff({
    buffId: 'formation.xuesha',
    expiresAtSeconds: 99,
    stacks: 1,
    name: '血煞阵',
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  decideInitialActions(xueshaLowEnc)
  advanceCombatTo(xueshaLowEnc, 5.1)
  assert.ok(Math.abs(xueshaLowEnc.player.hitpoints - 0.4) < 1e-9, '血量已低于 1 时血煞维持消耗不得将气血反抬回 1')

  const negRegenEnc = CombatEncounterState.create('neg-regen-shield', 2n, { stats: lowHpStats, skills: [] }, [{ stats: dummyStats, skills: [] }])
  negRegenEnc.player.hitpoints = 5
  negRegenEnc.player.shield = 80
  negRegenEnc.player.addBuff({
    buffId: 'buff.test-neg-regen',
    expiresAtSeconds: 99,
    stacks: 1,
    name: '腐毒',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.HpRegen, value: -20 }],
    statRatios: null,
    sourceUnitId: null,
  })
  decideInitialActions(negRegenEnc)
  advanceCombatTo(negRegenEnc, 5.1)
  assert.equal(negRegenEnc.player.hitpoints, 0)
  assert.equal(negRegenEnc.player.shield, 0, '负再生致死后必须清空单位残余护盾')

  // 3. buildActionParticipantSnapshot：过滤过期 Buff、推进空闲冷却、钳制初始血蓝并裁剪未装槽消耗品触发器
  const firstMonsterId = [...liveCatalog.monsters.keys()][0]
  const baseProfile = createDefaultProfile(liveCatalog)
  const sampleState = {
    playerId: 'p-snap',
    displayName: '测试队员',
    avatar: '',
    lastSimulatedAtTicks: ticksFromUnixSeconds(1000),
    realmLevel: 10,
    experience: 0,
    foundation: 0,
    combatExperience: 0,
    lifetimeExperience: 0,
    ageSeconds: 0,
    completedActions: 0,
    normalKills: 0,
    eliteKills: 0,
    bossKills: 0,
    totalDefeats: 0,
    defeatedMonsterIds: new Set(),
    traitIds: baseProfile.traitIds ?? [],
    unlockedTraits: baseProfile.unlockedTraits ?? [],
    traitLevelMap: null,
    confirmedLinggen: null,
    heavenGateEntered: false,
    effectiveLinggen: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
    genjiPoints: 0,
    coreAttributes: baseProfile.coreAttributes,
    abilitySlots: [{ abilityId: null, level: 1 }],
    abilityExperiences: {},
    equipment: [],
    equippedItemIds: [],
    techniqueExperiences: {},
    abilityTriggers: {},
    consumableTriggers: {
      'item.leiji-talisman': [],
      'item.unslotted-pill': [],
    },
    hitpoints: 999_999,
    maxHitpoints: 999_999,
    manapoints: -50,
    maxManapoints: 999_999,
    attackPower: 10,
    defense: 10,
    regenCarrySeconds: 0,
    combatSkills: {
      cooldowns: [{ abilityId: 'ability.pojun', remainingSeconds: 15 }],
      castingAbilityId: 'ability.pojun',
      castRemainingSeconds: 1.5,
      castCount: 2,
    },
    combatBuffCarry: [],
    buffs: [
      {
        buffId: 'buff.expired-atk',
        expiresAtUnixSeconds: 1005,
        stacks: 3,
        name: '过期增益',
        sourceItemId: null,
        effects: [{ channel: BuffEffectChannel.AttackPower, value: 500 }],
        statRatios: null,
      },
      {
        buffId: 'buff.active-atk',
        expiresAtUnixSeconds: 1050,
        stacks: 2,
        name: '有效增益',
        sourceItemId: null,
        effects: null,
        statRatios: null,
      },
    ],
    autoUseSlots: [
      {
        actionType: AutoUseBar.Combat,
        slotIndex: 0,
        itemId: 'item.leiji-talisman',
        quantity: 1,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'general',
      },
    ],
    respawnPolicy: 0,
    respawnTargetPlayerId: null,
    worldNodeId: 'node.yunxi-village',
    nodeBuildingEffects: {
      explorationSpeedRatio: 0,
      explorationOutputRatio: 0,
      alchemySpeedRatio: 0,
      alchemyOutputRatio: 0,
      cultivationOutputRatio: 0,
      combatHitpointRegen: 0,
      combatDamageReductionRatio: 0,
      monsterWeakenRatio: 0,
      gatheringSpeedRatio: 0,
      miningSpeedRatio: 0,
      forgingSpeedRatio: 0,
      talismanSpeedRatio: 0,
      formationSpeedRatio: 0,
      enhancementSpeedRatio: 0,
      combatManapointRegen: 0,
    },
    loopEnabled: true,
    simulationCarrySeconds: 0,
    wallet: new Map(),
  }
  const snap = buildActionParticipantSnapshot(sampleState, liveCatalog, 1010)
  assert.deepEqual(snap.externalBuffs, { 'buff.active-atk': 2 }, '快照时刻已过期的 Buff 必须剔除')
  assert.equal(snap.combatSkills.castingAbilityId, null, '存在空闲间隔时应取消旧读条并推进技能冷却')
  assert.ok(Math.abs(snap.combatSkills.cooldowns[0].remainingSeconds - 5) < 1e-9)
  assert.equal(snap.initialHitpoints, snap.stats.maxHitpoints)
  assert.equal(snap.initialManapoints, 0)
  assert.deepEqual(Object.keys(snap.consumableTriggers ?? {}), ['item.leiji-talisman'])

  // 4. 冷快照（liveBattle = null）瞬发符箓攻击处于读条反制窗口的怪物时，必须写回 channelingAttackedBuff
  assert.ok(firstMonsterId)
  const baseMonster = liveCatalog.monsters.get(firstMonsterId)
  const realCombatAction = [...liveCatalog.actions.values()].find(
    a => a.executionKind !== 'dungeon' && Boolean(a.combatEncounterId),
  )
  assert.ok(baseMonster && realCombatAction)
  const customMonsterId = `${firstMonsterId}__channel_counter_test`
  liveCatalog.monsters.set(customMonsterId, {
    ...baseMonster,
    id: customMonsterId,
    stats: {
      ...baseMonster.stats,
      skillBonusPoints: 0,
    },
    skills: [
      {
        abilityId: 'ability.test-counter-chant',
        level: 1,
        triggers: [],
        ability: {
          id: 'ability.test-counter-chant',
          name: '蓄雷引',
          castMilliseconds: 3000,
          channelingAttackedBuff: {
            buffId: 'buff.test-counter-guard',
            name: '反制护甲',
            durationSeconds: 8,
            baseStacks: 2,
            maxStacks: 10,
          },
        },
      },
    ],
  })
  try {
    const coldPlayer = new SimPlayerRuntime({
      ...sampleState,
      hitpoints: 500,
      maxHitpoints: 500,
      manapoints: 500,
      maxManapoints: 500,
      buffs: [],
      consumableTriggers: { 'item.leiji-talisman': [] },
    })
    coldPlayer.state.fabao = { ...sampleState.fabao, fabaoItemId: 'item.fabao-fantianyin' }
    coldPlayer.actions.push({
      id: 'act-cold-strike',
      actionId: realCombatAction.id,
      difficulty: 0,
      pvpEnabled: false,
      remainingRepeats: -1,
      completedRepeats: 0,
      status: ActionQueueStatus.Running,
      progressSeconds: 0,
      durationSeconds: 10,
      startedAtTicks: ticksFromUnixSeconds(1000),
      participation: null,
      expedition: {
        encounterId: realCombatAction.combatEncounterId,
        dungeonId: null,
        dungeonCurrentWave: 1,
        dungeonTotalWaves: 1,
        seed: 7n,
        waveNumber: 1,
        phase: CombatExpeditionPhase.Combat,
        phaseRemainingSeconds: 0,
        phaseDurationSeconds: 0,
        battleElapsedSeconds: 1.2,
        outcome: CombatOutcome.Running,
        playerHitpoints: 500,
        playerManapoints: 500,
        playerAttackCount: 0,
        playerWaveAbilities: [],
        playerState: {
          hitpoints: 500,
          manapoints: 500,
          shield: 0,
          nextAttackAtSeconds: 1.5,
          attackCount: 0,
          skillCastCount: 0,
          pendingSkillIndex: -1,
          threat: 100,
          threatBonusPoints: 0,
          bonusAbsorptionPoints: 0,
          skillCooldowns: [],
          buffs: [],
          traits: [],
          traitLevels: null,
        },
        allies: null,
        enemies: [
          {
            enemyId: customMonsterId,
            pendingAction: 'ability.test-counter-chant',
            pendingActionDurationSeconds: 3,
            state: {
              hitpoints: 50_000,
              manapoints: 100,
              shield: 0,
              nextAttackAtSeconds: 3,
              attackCount: 0,
              skillCastCount: 0,
              pendingSkillIndex: 0,
              threat: 100,
              threatBonusPoints: 0,
              bonusAbsorptionPoints: 0,
              skillCooldowns: [],
              buffs: [],
            },
          },
        ],
      },
    })
    const wallet = new AssetWallet(
      'p-snap',
      new Map([[assetKeyString('item.leiji-talisman', ''), 2]]),
    )
    const events = new SimEventTail()
    coldPlayer.actions[0].expedition.playerState.fabaoPaidMana = 9900
    const deltas = activateInstantConsumables(coldPlayer, liveCatalog, wallet, ticksFromUnixSeconds(1010), events, null, null)
    const payer = coldPlayer.actions[0].expedition.playerState
    assert.ok(payer.shield > 0)
    assert.ok(Math.abs(payer.shield - (500 - coldPlayer.state.manapoints) * 1.5 * 9900 / 14900) < 1e-9)
    const updatedEnemyBuffs = coldPlayer.actions[0].expedition?.enemies?.[0]?.state.buffs ?? []
    assert.ok(
      updatedEnemyBuffs.some(b => b.buffId === 'buff.test-counter-guard' && b.stacks === 2),
      `冷快照下瞬发攻击型消耗品击中读条敌人后，必须触发 channelingAttackedBuff 并回写至 expedition.enemies (deltas=${JSON.stringify(deltas)}, buffs=${JSON.stringify(updatedEnemyBuffs)}, events=${JSON.stringify(events.toDtos())})`,
    )
  } finally {
    liveCatalog.monsters.delete(customMonsterId)
  }
})

test('GA-FIX-20261212-50: 秘境团灭帧死亡计数补记、同帧复活与DoT倒地不误断Boss读条、战斗临时上限下平面回血回蓝丹药结算', async () => {
  const { AutoUseBar, BuffEffectChannel } = await import('./rules.ts')
  const { activateInstantConsumables } = await import('./resourceBoundaries.ts')
  const {
    ActionQueueStatus,
    AssetWallet,
    CombatExpeditionPhase,
    SimEventTail,
    SimPlayerRuntime,
    assetKeyString,
  } = await import('./simulationState.ts')
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const liveCatalog = buildGameDataCatalog(buildSimulatorCatalogPayload())

  const allyStats = createCombatantStats(1000, 20, 10, 100, 200, 0, CombatDamageKind.Physical, {
    maxManapoints: 200,
    hpRegen: 0,
    mpRegen: 0,
  })
  const bossStats = createCombatantStats(50_000, 30, 20, 100, 500, 0, CombatDamageKind.Spell, {
    maxManapoints: 500,
    hpRegen: 0,
    mpRegen: 0,
  })
  const bossLongCastSkill = {
    abilityId: 'ability.test-boss-cataclysm',
    level: 1,
    triggers: [],
    ability: {
      id: 'ability.test-boss-cataclysm',
      name: '太初灭世印',
      category: 'spell',
      element: 'none',
      targetType: 'targetEnemy',
      castMilliseconds: 12_000,
      cooldownMilliseconds: 20_000,
      manaCost: 50,
      damageRatio: 1.0,
      flatDamage: 100,
    },
  }

  // 1. 秘境（wipeEndsBattle = true）最后一名存活队友倒地致团灭帧，必须正常登记死亡记录并打断全场读条
  const wipeEnc = CombatEncounterState.createAllied(
    'dungeon-wipe-last-down',
    11n,
    [
      { stats: allyStats, skills: [] },
      { stats: allyStats, skills: [] },
    ],
    0,
    [{ stats: bossStats, skills: [bossLongCastSkill] }],
    10,
    true,
  )
  decideInitialActions(wipeEnc)
  assert.equal(wipeEnc.enemies[0].pendingSkillIndex, 0)
  wipeEnc.playerAllies[1].hitpoints = 0
  wipeEnc.playerAllies[1].respawnAtSeconds = 15
  wipeEnc.playerAllies[1].respawnDeadlineSeconds = 25
  wipeEnc.playerAllies[0].hitpoints = 5
  wipeEnc.playerAllies[0].addBuff({
    buffId: 'buff.test-wipe-dot',
    expiresAtSeconds: 99,
    stacks: 1,
    name: '蚀髓毒',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.HpRegen, value: -20 }],
    statRatios: null,
    sourceUnitId: null,
  })
  wipeEnc.notifyAliveCountsChanged()

  const wipeRes = advanceCombatTo(wipeEnc, 5.1)
  assert.equal(wipeEnc.outcome, CombatOutcome.EnemyWon)
  assert.deepEqual(wipeRes.playerDeathTimestamps, [5], '秘境团灭帧最后倒地的玩家自身必须被记入 playerDeathTimestamps')
  assert.equal(wipeEnc.enemies[0].pendingSkillIndex, -1, '秘境真团灭后必须打断 Boss 读条')

  // 2. 同帧（t = 5.0s）队友 A 倒地复活 + 队友 B 被周期负再生毒死，不得误判假团灭而打断存活 Boss 正在吟唱的大招
  const relayEnc = CombatEncounterState.createAllied(
    'same-tick-revive-and-dot-down',
    13n,
    [
      { stats: allyStats, skills: [] },
      { stats: allyStats, skills: [] },
    ],
    0,
    [{ stats: bossStats, skills: [bossLongCastSkill] }],
    5,
    false,
  )
  decideInitialActions(relayEnc)
  assert.equal(relayEnc.enemies[0].pendingSkillIndex, 0)
  assert.ok(Math.abs(relayEnc.enemies[0].nextAttackAtSeconds - 12) < 1e-9)

  relayEnc.playerAllies[0].hitpoints = 0
  relayEnc.playerAllies[0].respawnAtSeconds = 5
  relayEnc.playerAllies[0].respawnDeadlineSeconds = 10
  relayEnc.playerAllies[1].hitpoints = 5
  relayEnc.playerAllies[1].addBuff({
    buffId: 'buff.test-relay-dot',
    expiresAtSeconds: 99,
    stacks: 1,
    name: '腐骨瘴',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.HpRegen, value: -20 }],
    statRatios: null,
    sourceUnitId: null,
  })
  relayEnc.notifyAliveCountsChanged()

  const relayRes = advanceCombatTo(relayEnc, 5.1)
  assert.equal(relayEnc.outcome, CombatOutcome.Running)
  assert.equal(relayEnc.playerAllies[0].isAlive, true, '队友 A 在 t=5.0s 应准时满血复活')
  assert.equal(relayEnc.playerAllies[1].isAlive, false, '队友 B 在 t=5.0s 应因周期负再生倒地')
  assert.equal(relayEnc.playerAllies[1].respawnAtSeconds, 10, '队友 B 倒地后应登记下一轮复活计时')
  assert.deepEqual(relayRes.playerRespawnTimestamps, [5])
  assert.deepEqual(relayRes.allyDeathMarks, [{ memberIndex: 1, atSeconds: 5 }])
  assert.equal(relayEnc.enemies[0].pendingSkillIndex, 0, '同帧接力存活时严禁误断存活 Boss 正在进行的读条')
  assert.ok(Math.abs(relayEnc.enemies[0].nextAttackAtSeconds - 12) < 1e-9)

  // 3. 战斗临时气血/灵力上限高于面板外层上限时（含冷快照与热战实例），平面回血/回蓝丹药必须按战斗单位上限结算
  const basePotion = [...liveCatalog.items.values()].find(
    it => it.consumable && it.consumable.usableInBars.has(AutoUseBar.Combat),
  )
  assert.ok(basePotion)
  const testFlatPillId = 'item.test-flat-hp-mp-pill'
  const rawPillHp = 120
  const rawPillMp = 60
  liveCatalog.items.set(testFlatPillId, {
    ...basePotion,
    id: testFlatPillId,
    name: '测试固本回气丹',
    displaySubCategory: 'pill',
    consumable: {
      ...basePotion.consumable,
      isContinuous: false,
      durable: false,
      cooldownSeconds: 5,
      manaCostRatio: 0,
      strike: null,
      triggers: [],
    },
  })
  liveCatalog.rawItems.set(testFlatPillId, {
    id: testFlatPillId,
    consumable: {
      hitpointRestore: rawPillHp,
      manapointRestore: rawPillMp,
      hitpointRestoreRegenRatio: 0,
      shieldMaxHpRatio: 0,
    },
  })
  const flatHpPill = liveCatalog.items.get(testFlatPillId)
  try {

  const baseProfile = createDefaultProfile(liveCatalog)
  const realCombatAction = [...liveCatalog.actions.values()].find(
    a => a.executionKind !== 'dungeon' && Boolean(a.combatEncounterId),
  )
  const firstMonsterId = [...liveCatalog.monsters.keys()][0]
  assert.ok(realCombatAction && firstMonsterId)

  const tempRuntimeProbe = new SimPlayerRuntime({
    playerId: 'p-probe',
    displayName: '探针修士',
    avatar: '',
    lastSimulatedAtTicks: ticksFromUnixSeconds(1000),
    realmLevel: 20,
    experience: 0,
    foundation: 0,
    combatExperience: 0,
    lifetimeExperience: 0,
    ageSeconds: 0,
    completedActions: 0,
    normalKills: 0,
    eliteKills: 0,
    bossKills: 0,
    totalDefeats: 0,
    defeatedMonsterIds: new Set(),
    traitIds: baseProfile.traitIds ?? [],
    unlockedTraits: baseProfile.unlockedTraits ?? [],
    traitLevelMap: null,
    confirmedLinggen: null,
    heavenGateEntered: false,
    effectiveLinggen: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
    genjiPoints: 0,
    coreAttributes: {
      staminaExp: 50_000,
      meridiansExp: 20_000,
      attackExp: 0,
      boneExp: 0,
      agilityExp: 0,
      consciousnessExp: 0,
    },
    abilitySlots: [{ abilityId: null, level: 1 }],
    abilityExperiences: {},
    equipment: [],
    equippedItemIds: [],
    techniqueExperiences: {},
    abilityTriggers: {},
    consumableTriggers: { [flatHpPill.id]: [] },
    hitpoints: 100,
    maxHitpoints: 100,
    manapoints: 100,
    maxManapoints: 100,
    attackPower: 10,
    defense: 10,
    regenCarrySeconds: 0,
    combatSkills: null,
    combatBuffCarry: [],
    buffs: [],
    autoUseSlots: [
      {
        actionType: AutoUseBar.Combat,
        slotIndex: 0,
        itemId: flatHpPill.id,
        quantity: 2,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'general',
      },
    ],
    respawnPolicy: 0,
    respawnTargetPlayerId: null,
    worldNodeId: 'node.yunxi-village',
    nodeBuildingEffects: {
      explorationSpeedRatio: 0,
      explorationOutputRatio: 0,
      alchemySpeedRatio: 0,
      alchemyOutputRatio: 0,
      cultivationOutputRatio: 0,
      combatHitpointRegen: 0,
      combatDamageReductionRatio: 0,
      monsterWeakenRatio: 0,
      gatheringSpeedRatio: 0,
      miningSpeedRatio: 0,
      forgingSpeedRatio: 0,
      talismanSpeedRatio: 0,
      formationSpeedRatio: 0,
      enhancementSpeedRatio: 0,
      combatManapointRegen: 0,
    },
    loopEnabled: true,
    simulationCarrySeconds: 0,
    wallet: new Map(),
  })
  const combatMaxHp = tempRuntimeProbe.resolveAttributesForCombat(liveCatalog, [], null).maxHitpoints
  assert.ok(combatMaxHp > 250, `探针战斗气血上限应高于 250，实际=${combatMaxHp}`)

  // 外层 maxHitpoints=100（低于战斗期冻结上限 combatMaxHp），当前战斗气血=150（已高于外层上限但未满战斗上限）
  const startHp = Math.min(combatMaxHp - 10, 150)
  tempRuntimeProbe.state.hitpoints = startHp
  tempRuntimeProbe.state.maxHitpoints = 100
  tempRuntimeProbe.actions.push({
    id: 'act-cold-pill',
    actionId: realCombatAction.id,
    difficulty: 0,
    pvpEnabled: false,
    remainingRepeats: -1,
    completedRepeats: 0,
    status: ActionQueueStatus.Running,
    progressSeconds: 0,
    durationSeconds: 10,
    startedAtTicks: ticksFromUnixSeconds(1000),
    participation: null,
    expedition: {
      encounterId: realCombatAction.combatEncounterId,
      dungeonId: null,
      dungeonCurrentWave: 1,
      dungeonTotalWaves: 1,
      seed: 19n,
      waveNumber: 1,
      phase: CombatExpeditionPhase.Combat,
      phaseRemainingSeconds: 0,
      phaseDurationSeconds: 0,
      battleElapsedSeconds: 2.0,
      outcome: CombatOutcome.Running,
      playerHitpoints: startHp,
      playerManapoints: 100,
      playerAttackCount: 0,
      playerWaveAbilities: [],
      playerState: {
        hitpoints: startHp,
        manapoints: 100,
        shield: 0,
        nextAttackAtSeconds: 2.5,
        attackCount: 0,
        skillCastCount: 0,
        pendingSkillIndex: -1,
        threat: 100,
        threatBonusPoints: 0,
        bonusAbsorptionPoints: 0,
        skillCooldowns: [],
        buffs: [
          {
            buffId: 'buff.test-missing-hp-derived',
            expiresAtSeconds: 60,
            stacks: 99,
            name: '燃血狂战',
            resetOnWave: true,
            missingHitpointsPerStack: 10,
            effects: null,
            statRatios: null,
            sourceUnitId: null,
          },
        ],
        traits: [],
        traitLevels: null,
      },
      allies: null,
      enemies: [
        {
          enemyId: firstMonsterId,
          pendingAction: null,
          pendingActionDurationSeconds: 0,
          state: {
            hitpoints: 5000,
            manapoints: 100,
            shield: 0,
            nextAttackAtSeconds: 3,
            attackCount: 0,
            skillCastCount: 0,
            pendingSkillIndex: -1,
            threat: 100,
            threatBonusPoints: 0,
            bonusAbsorptionPoints: 0,
            skillCooldowns: [],
            buffs: [],
          },
        },
      ],
    },
  })

  const pillWallet = new AssetWallet('p-probe', new Map([[assetKeyString(flatHpPill.id, ''), 2]]))
  const pillEvents = new SimEventTail()
  const pillDeltas = activateInstantConsumables(
    tempRuntimeProbe,
    liveCatalog,
    pillWallet,
    ticksFromUnixSeconds(1010),
    pillEvents,
    null,
    null,
  )
  assert.equal(pillDeltas.length, 1)
  const expectedColdHp = Math.min(combatMaxHp, startHp + rawPillHp)
  assert.ok(expectedColdHp > 100, '冷快照回血后气血必须突破外层旧上限 100')
  assert.ok(Math.abs(tempRuntimeProbe.state.hitpoints - expectedColdHp) < 1e-9)
  assert.ok(Math.abs(tempRuntimeProbe.actions[0].expedition.playerHitpoints - expectedColdHp) < 1e-9)
  assert.ok(Math.abs(tempRuntimeProbe.actions[0].expedition.playerState.hitpoints - expectedColdHp) < 1e-9)
  const syncedDerivedBuff = tempRuntimeProbe.actions[0].expedition.playerState.buffs[0]
  assert.equal(
    syncedDerivedBuff.stacks,
    Math.floor(Math.max(0, combatMaxHp - expectedColdHp) / 10 + 1e-9),
    '冷快照吃药后必须按战斗气血上限同步派生层数 Buff',
  )

  // 热战斗态（liveBattle !== null）：战斗临时气血上限 2000 高于面板外层 maxHitpoints 100，吃药后按 2000 钳制并同步派生层数
  const liveHotStats = createCombatantStats(2000, 20, 10, 100, 200, 0, CombatDamageKind.Physical, {
    maxManapoints: 600,
  })
  const liveHotEnc = CombatEncounterState.create(
    realCombatAction.combatEncounterId,
    29n,
    { stats: liveHotStats, skills: [] },
    [{ stats: bossStats, skills: [] }],
  )
  liveHotEnc.player.hitpoints = 1500
  liveHotEnc.player.manapoints = 400
  liveHotEnc.player.addBuff({
    buffId: 'buff.test-live-missing-hp',
    expiresAtSeconds: 60,
    stacks: 99,
    name: '燃血',
    resetOnWave: true,
    missingHitpointsPerStack: 10,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  tempRuntimeProbe.state.autoUseSlots[0].cooldownUntilUnixSeconds = 0
  const hotDeltas = activateInstantConsumables(
    tempRuntimeProbe,
    liveCatalog,
    pillWallet,
    ticksFromUnixSeconds(1020),
    pillEvents,
    null,
    liveHotEnc,
  )
  assert.equal(hotDeltas.length, 1)
  const expectedHotHp = Math.min(2000, 1500 + rawPillHp)
  assert.ok(Math.abs(liveHotEnc.player.hitpoints - expectedHotHp) < 1e-9)
  assert.ok(Math.abs(tempRuntimeProbe.state.hitpoints - expectedHotHp) < 1e-9)
  assert.equal(
    liveHotEnc.player.buffStacks('buff.test-live-missing-hp'),
    Math.floor(Math.max(0, 2000 - expectedHotHp) / 10 + 1e-9),
  )
  } finally {
    liveCatalog.items.delete(testFlatPillId)
    liveCatalog.rawItems.delete(testFlatPillId)
  }
})

test('GA-FIX-20261212-59: 单人 PVE 条件型持续战斗消耗品（阵盘）在战内自然边界满足触发条件时即时补能并精确扣除剩余时长', async () => {
  const { SimPlayerRuntime, assetKeyString } = await import('./simulationState.ts')
  const { AutoUseBar } = await import('./rules.ts')
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)

  const formationItems = [...liveCatalog.items.values()].filter(
    it =>
      it.subCategory === 'formation' &&
      it.consumable &&
      it.consumable.isContinuous &&
      !it.consumable.durable &&
      it.consumable.durationSeconds > 0 &&
      it.consumable.usableInBars.has(AutoUseBar.Combat) &&
      Array.isArray(liveCatalog.rawItems.get(it.id)?.consumable?.buffs) &&
      liveCatalog.rawItems.get(it.id).consumable.buffs.length > 0,
  )
  assert.ok(formationItems.length >= 2, '目录中应至少存在 2 种持续战斗阵盘用于双槽同窗验证')
  const activeDisk = formationItems[0]
  const conditionalDisk =
    formationItems.find(it => it.id.includes('zhenyue')) ?? formationItems[1]
  const conditionalBuffId = String(
    liveCatalog.rawItems.get(conditionalDisk.id).consumable.buffs[0].buffId,
  )

  const realCombatAction = [...liveCatalog.actions.values()].find(
    a => a.executionKind !== 'dungeon' && Boolean(a.combatEncounterId),
  )
  const baseMonster = [...liveCatalog.monsters.values()][0]
  assert.ok(realCombatAction && baseMonster)

  const testMonsterId = 'monster.test-midwindow-heavy-hitter'
  try {
    const baseProfile = createDefaultProfile(liveCatalog)
    const runtime = new SimPlayerRuntime({
      playerId: 'p-sustained-wake',
      displayName: '阵修散人',
      avatar: '',
      lastSimulatedAtTicks: ticksFromUnixSeconds(1000),
      realmLevel: 10,
      experience: 0,
      foundation: 0,
      combatExperience: 0,
      lifetimeExperience: 0,
      ageSeconds: 0,
      completedActions: 0,
      normalKills: 0,
      eliteKills: 0,
      bossKills: 0,
      totalDefeats: 0,
      defeatedMonsterIds: new Set(),
      traitIds: baseProfile.traitIds ?? [],
      unlockedTraits: baseProfile.unlockedTraits ?? [],
      traitLevelMap: null,
      confirmedLinggen: null,
      heavenGateEntered: false,
      effectiveLinggen: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
      genjiPoints: 0,
      coreAttributes: {
        staminaExp: 10_000,
        meridiansExp: 5_000,
        attackExp: 0,
        boneExp: 0,
        agilityExp: 0,
        consciousnessExp: 0,
      },
      abilitySlots: [{ abilityId: null, level: 1 }],
      abilityExperiences: {},
      equipment: [],
      equippedItemIds: [],
      techniqueExperiences: {},
      abilityTriggers: {},
      consumableTriggers: {
        [activeDisk.id]: [],
        [conditionalDisk.id]: [
          {
            dependency: 'self',
            condition: 'current-hp-percentage',
            comparator: 'less-than',
            value: 60,
          },
        ],
      },
      hitpoints: 500,
      maxHitpoints: 500,
      manapoints: 200,
      maxManapoints: 200,
      attackPower: 10,
      defense: 0,
      regenCarrySeconds: 0,
      combatSkills: null,
      combatBuffCarry: [],
      buffs: [],
      autoUseSlots: [
        {
          actionType: AutoUseBar.Combat,
          slotIndex: 0,
          itemId: activeDisk.id,
          quantity: 2,
          enabled: true,
          remainingDurationSeconds: 20.0,
          cooldownUntilUnixSeconds: 0,
          group: 'general',
        },
        {
          actionType: AutoUseBar.Combat,
          slotIndex: 1,
          itemId: conditionalDisk.id,
          quantity: 3,
          enabled: true,
          remainingDurationSeconds: 0,
          cooldownUntilUnixSeconds: 0,
          group: 'general',
        },
      ],
      respawnPolicy: 0,
      respawnTargetPlayerId: null,
      worldNodeId: [...(realCombatAction.allowedNodeIds ?? [])][0] ?? 'node.yunxi-village',
      nodeBuildingEffects: {
        explorationSpeedRatio: 0,
        explorationOutputRatio: 0,
        alchemySpeedRatio: 0,
        alchemyOutputRatio: 0,
        cultivationOutputRatio: 0,
        combatHitpointRegen: 0,
        combatDamageReductionRatio: 0,
        monsterWeakenRatio: 0,
        gatheringSpeedRatio: 0,
        miningSpeedRatio: 0,
        forgingSpeedRatio: 0,
        talismanSpeedRatio: 0,
        formationSpeedRatio: 0,
        enhancementSpeedRatio: 0,
        combatManapointRegen: 0,
      },
      loopEnabled: true,
      simulationCarrySeconds: 0,
      wallet: new Map(),
    })

    const combatStats = runtime.resolveAttributesForCombat(liveCatalog, [], null)
    const maxHp = combatStats.maxHitpoints
    liveCatalog.monsters.set(testMonsterId, {
      ...baseMonster,
      id: testMonsterId,
      name: '破阵重锤妖',
      skills: [],
      stats: createCombatantStats(
        20_000,
        Math.ceil(maxHp * 0.3),
        10,
        100_000,
        0,
        0,
        CombatDamageKind.True,
        { attackIntervalSeconds: 10.0, critChancePoints: -10_000, resistanceBase: liveCatalog.expectedAttributes.at(25).armor },
      ),
    })
    // 起始气血设为 75%（高于 60% 阈值，进窗瞬间不触发）；t=1.6s 受击后跌破 60% 立即唤醒条件阵盘
    const initialHp = Math.floor(maxHp * 0.75)
    runtime.state.maxHitpoints = maxHp
    runtime.state.hitpoints = initialHp

    runtime.actions.push({
      id: 'act-sustained-midwindow',
      actionId: realCombatAction.id,
      difficulty: 0,
      pvpEnabled: false,
      remainingRepeats: -1,
      completedRepeats: 0,
      status: ActionQueueStatus.Running,
      progressSeconds: 0,
      durationSeconds: 10,
      startedAtTicks: ticksFromUnixSeconds(1000),
      participation: null,
      expedition: {
        encounterId: realCombatAction.combatEncounterId,
        dungeonId: null,
        dungeonCurrentWave: 1,
        dungeonTotalWaves: 1,
        seed: 7n,
        waveNumber: 1,
        phase: CombatExpeditionPhase.Combat,
        phaseElapsedSeconds: 0,
        phaseDurationSeconds: 0,
        battleElapsedSeconds: 0,
        outcome: CombatOutcome.Running,
        playerHitpoints: initialHp,
        playerManapoints: combatStats.maxManapoints,
        playerNextAttackAtSeconds: 10.0,
        playerAttackCount: 0,
        playerThreat: 100,
        playerRespawnAtSeconds: null,
        selfIndex: 0,
        playerWaveAbilities: null,
        recentEvents: null,
        entryPreCombatHitpoints: null,
        entryPreCombatManapoints: null,
        playerState: {
          hitpoints: initialHp,
          manapoints: combatStats.maxManapoints,
          shield: 0,
          nextAttackAtSeconds: 10.0,
          attackCount: 0,
          skillCastCount: 0,
          pendingSkillIndex: -1,
          threat: 100,
          threatBonusPoints: 0,
          bonusAbsorptionPoints: 0,
          skillCooldownUntil: null,
          skillCooldowns: [],
          buffs: [],
          respawnAtSeconds: null,
          respawnPolicy: 0,
          respawnTargetIndex: -1,
          respawnDeadlineSeconds: null,
          respawnWaitingUntilSeconds: null,
          traits: [],
          traitLevels: null,
        },
        allies: null,
        enemies: [
          {
            enemyId: testMonsterId,
            pendingAction: null,
            pendingActionDurationSeconds: 0,
            state: {
              hitpoints: 20_000,
              manapoints: 100,
              shield: 0,
              nextAttackAtSeconds: 1.6,
              attackCount: 0,
              skillCastCount: 0,
              pendingSkillIndex: -1,
              threat: 100,
              threatBonusPoints: 0,
              bonusAbsorptionPoints: 0,
              skillCooldownUntil: null,
              skillCooldowns: [],
              buffs: [],
              respawnAtSeconds: null,
              respawnPolicy: 0,
              respawnTargetIndex: -1,
              respawnDeadlineSeconds: null,
              respawnWaitingUntilSeconds: null,
              traits: [],
              traitLevels: null,
            },
          },
        ],
      },
    })

    const initialAssets = new Map([
      [assetKeyString(activeDisk.id, ''), 2],
      [assetKeyString(conditionalDisk.id, ''), 3],
    ])
    const res = advanceSimulationTo(
      runtime,
      ticksFromUnixSeconds(1005),
      liveCatalog,
      initialAssets,
    )

    // 1) 条件阵盘必须在 t=1001.6s（战内自然受击边界）立即激活，绝不延迟到 t=1005s 窗口收尾
    const activatedEv = res.events.find(
      ev => ev.code === 'auto-use.activated' && ev.itemDeltas?.[conditionalDisk.id] === -1,
    )
    assert.ok(activatedEv, '受击跌破 60% 气血时应触发条件阵盘自动使用事件')
    assert.ok(
      Math.abs(ticksToUnixSeconds(activatedEv.atTicks) - 1001.6) < 1e-6,
      `条件阵盘激活时刻应精确为 1001.6s，实际=${ticksToUnixSeconds(activatedEv.atTicks)}`,
    )
    assert.deepEqual(res.assetDeltas, [
      { itemId: conditionalDisk.id, variant: '', quantity: -1 },
    ])

    // 2) 窗口收尾在 t=1005.0s：条件阵盘自 1.6s 生效至 5.0s 仅消耗 3.4s；原已生效槽精确消耗 1.6 + 3.4 = 5.0s（零双扣）
    const expectedConditionalRem = conditionalDisk.consumable.durationSeconds - (5.0 - 1.6)
    assert.ok(
      Math.abs(runtime.state.autoUseSlots[1].remainingDurationSeconds - expectedConditionalRem) < 1e-9,
      `条件阵盘剩余时长应为 ${expectedConditionalRem}，实际=${runtime.state.autoUseSlots[1].remainingDurationSeconds}`,
    )
    assert.ok(
      Math.abs(runtime.state.autoUseSlots[0].remainingDurationSeconds - 15.0) < 1e-9,
      `同窗已激活持续槽总扣减应精确为 5.0s（剩余 15.0s），实际=${runtime.state.autoUseSlots[0].remainingDurationSeconds}`,
    )

    // 3) 战内玩家单位已立即挂载该阵盘增益（resetOnWave=true，到期时刻精确对齐 1.6 + durationSeconds）
    const battleBuff = runtime.actions[0].expedition?.playerState?.buffs?.find(
      b => b.buffId === conditionalBuffId,
    )
    assert.ok(battleBuff, '战内玩家快照应立即持有条件阵盘注入的战斗 Buff')
    assert.equal(battleBuff.resetOnWave, true)
    assert.ok(
      Math.abs(battleBuff.expiresAtSeconds - (1.6 + conditionalDisk.consumable.durationSeconds)) < 1e-9,
      `战内阵盘 Buff 到期秒数应为 ${1.6 + conditionalDisk.consumable.durationSeconds}，实际=${battleBuff.expiresAtSeconds}`,
    )
  } finally {
    liveCatalog.monsters.delete(testMonsterId)
  }
})

test('GA-FIX-20261213-05 & 08: talismanCooldowns 过期裁剪与通用槽/术法位同拍防双发，及持续槽残留时长战中耗尽续杯与存活门禁', async () => {
  const { SimPlayerRuntime, assetKeyString, PlayerSectionKind } = await import('./simulationState.ts')
  const { AutoUseBar, TECHNIQUE_SUBCATEGORY_TALISMAN, TraitIds } = await import('./rules.ts')
  const { pruneExpiredTalismanCooldowns, prepareResourceBoundaryCore, AssetWallet } = await import('./resourceBoundaries.ts').then(async m => ({
    ...m,
    AssetWallet: (await import('./simulationState.ts')).AssetWallet,
  }))
  const { hasDepletedCombatSustainedSlot } = await import('./combatActionRules.ts')

  // 1) pruneExpiredTalismanCooldowns 精确裁剪到期与非法值，保留未到期条目
  const cdMap = {
    'item.expired': 1000,
    'item.nan': Number.NaN,
    'item.active': 1015,
  }
  assert.equal(pruneExpiredTalismanCooldowns(cdMap, 1000), true)
  assert.deepEqual(cdMap, { 'item.active': 1015 })
  assert.equal(pruneExpiredTalismanCooldowns(cdMap, 1014), false)

  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const talisman = [...liveCatalog.items.values()].find(
    it =>
      it.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN &&
      it.consumable &&
      !it.consumable.isContinuous &&
      !it.consumable.durable &&
      it.consumable.usableInBars.has(AutoUseBar.Combat) &&
      it.consumable.strike !== null,
  )
  const disk = [...liveCatalog.items.values()].find(
    it =>
      it.subCategory === 'formation' &&
      it.consumable &&
      it.consumable.isContinuous &&
      !it.consumable.durable &&
      it.consumable.durationSeconds > 0 &&
      it.consumable.usableInBars.has(AutoUseBar.Combat),
  )
  const realCombatAction = [...liveCatalog.actions.values()].find(
    a => a.executionKind !== 'dungeon' && Boolean(a.combatEncounterId),
  )
  const baseMonster = [...liveCatalog.monsters.values()][0]
  assert.ok(talisman && disk && realCombatAction && baseMonster)

  const testMonsterId = 'monster.test-r41-target'
  liveCatalog.monsters.set(testMonsterId, {
    ...baseMonster,
    id: testMonsterId,
    name: '木桩傀儡',
    skills: [],
    stats: createCombatantStats(50_000, 10, 1.5, 1000, 0, 0, CombatDamageKind.Physical, {
      attackIntervalSeconds: 1.5,
      critChancePoints: -10_000,
    }),
  })

  try {
    const baseProfile = createDefaultProfile(liveCatalog)
    const runtime = new SimPlayerRuntime({
      playerId: 'p-r41-talisman',
      displayName: '符阵道人',
      avatar: '',
      lastSimulatedAtTicks: ticksFromUnixSeconds(1000),
      realmLevel: 20,
      experience: 0,
      foundation: 0,
      combatExperience: 0,
      lifetimeExperience: 0,
      ageSeconds: 0,
      completedActions: 0,
      normalKills: 0,
      eliteKills: 0,
      bossKills: 0,
      totalDefeats: 0,
      defeatedMonsterIds: new Set(),
      traitIds: [TraitIds.Fufatianming],
      unlockedTraits: [TraitIds.Fufatianming],
      traitLevelMap: null,
      confirmedLinggen: null,
      heavenGateEntered: false,
      effectiveLinggen: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
      genjiPoints: 0,
      coreAttributes: {
        staminaExp: 50_000,
        meridiansExp: 50_000,
        attackExp: 20_000,
        boneExp: 10_000,
        agilityExp: 10_000,
        consciousnessExp: 20_000,
      },
      abilitySlots: [
        { abilityId: null, level: 1 },
        { abilityId: talisman.id, level: 1 },
      ],
      abilityExperiences: {},
      equipment: [],
      equippedItemIds: [],
      techniqueExperiences: {},
      abilityTriggers: { [talisman.id]: [] },
      consumableTriggers: { [talisman.id]: [], [disk.id]: [] },
      talismanCooldowns: { 'item.stale-talisman': 990 },
      hitpoints: 5000,
      maxHitpoints: 5000,
      manapoints: 5000,
      maxManapoints: 5000,
      attackPower: 50,
      defense: 10,
      regenCarrySeconds: 0,
      combatSkills: { cooldowns: [], castingAbilityId: null, castRemainingSeconds: 0, castCount: 0 },
      combatBuffCarry: [],
      buffs: [],
      autoUseSlots: [
        {
          actionType: AutoUseBar.Combat,
          slotIndex: 0,
          itemId: talisman.id,
          quantity: 10,
          enabled: true,
          remainingDurationSeconds: 0,
          cooldownUntilUnixSeconds: 0,
          group: 'general',
        },
        {
          actionType: AutoUseBar.Combat,
          slotIndex: 1,
          itemId: disk.id,
          quantity: 5,
          enabled: true,
          remainingDurationSeconds: 1.2,
          cooldownUntilUnixSeconds: 0,
          group: 'general',
        },
      ],
      respawnPolicy: 0,
      respawnTargetPlayerId: null,
      worldNodeId: [...(realCombatAction.allowedNodeIds ?? [])][0] ?? 'node.yunxi-village',
      nodeBuildingEffects: {
        explorationSpeedRatio: 0,
        explorationOutputRatio: 0,
        alchemySpeedRatio: 0,
        alchemyOutputRatio: 0,
        cultivationOutputRatio: 0,
        combatHitpointRegen: 0,
        combatDamageReductionRatio: 0,
        monsterWeakenRatio: 0,
        gatheringSpeedRatio: 0,
        miningSpeedRatio: 0,
        forgingSpeedRatio: 0,
        talismanSpeedRatio: 0,
        formationSpeedRatio: 0,
        enhancementSpeedRatio: 0,
        combatManapointRegen: 0,
      },
      loopEnabled: true,
      simulationCarrySeconds: 0,
      wallet: new Map(),
    })

    const combatStats = runtime.resolveAttributesForCombat(liveCatalog, [TraitIds.Fufatianming], null)
    runtime.state.maxHitpoints = combatStats.maxHitpoints
    runtime.state.hitpoints = combatStats.maxHitpoints
    runtime.state.maxManapoints = combatStats.maxManapoints
    runtime.state.manapoints = combatStats.maxManapoints

    // 2) hasDepletedCombatSustainedSlot 存活/运行门禁与 pendingBattleSeconds 预判
    const probeEnc = CombatEncounterState.create(
      realCombatAction.combatEncounterId,
      11n,
      { stats: combatStats, skills: [] },
      [{ stats: liveCatalog.monsters.get(testMonsterId).stats, skills: [] }],
    )
    assert.equal(hasDepletedCombatSustainedSlot(runtime, liveCatalog, probeEnc, 0.5), false)
    assert.equal(hasDepletedCombatSustainedSlot(runtime, liveCatalog, probeEnc, 1.5), true)
    probeEnc.player.hitpoints = 0
    assert.equal(
      hasDepletedCombatSustainedSlot(runtime, liveCatalog, probeEnc, 5.0),
      false,
      '玩家倒地躺尸期间严禁提前唤醒持续槽扣时',
    )

    // 3) 寻敌 1.0s 后入战（避开外层窗口起点对持续槽 1.2s 的切分），入战后同拍通用槽+术法位同款符箓只发 1 张，且残留 1.2s 阵盘在 t_battle=1.5s 自然边界即时耗尽续杯
    runtime.actions.push({
      id: 'act-r41-sync',
      actionId: realCombatAction.id,
      difficulty: 0,
      pvpEnabled: false,
      remainingRepeats: -1,
      completedRepeats: 0,
      status: ActionQueueStatus.Running,
      progressSeconds: 0,
      durationSeconds: 10,
      startedAtTicks: ticksFromUnixSeconds(1000),
      participation: null,
      expedition: {
        encounterId: realCombatAction.combatEncounterId,
        dungeonId: null,
        dungeonCurrentWave: 1,
        dungeonTotalWaves: 1,
        seed: 13n,
        waveNumber: 1,
        phase: CombatExpeditionPhase.Search,
        phaseElapsedSeconds: 0,
        phaseDurationSeconds: 1.0,
        battleElapsedSeconds: 0,
        outcome: CombatOutcome.Running,
        playerHitpoints: combatStats.maxHitpoints,
        playerManapoints: combatStats.maxManapoints,
        playerNextAttackAtSeconds: 10,
        playerAttackCount: 0,
        playerThreat: 100,
        playerRespawnAtSeconds: null,
        selfIndex: 0,
        playerWaveAbilities: [
          {
            slot: { abilityId: talisman.id, level: 1 },
            triggers: [],
          },
        ],
        recentEvents: null,
        entryPreCombatHitpoints: null,
        entryPreCombatManapoints: null,
        playerState: null,
        allies: null,
        enemies: null,
      },
    })

    // 先验证波次定格术法槽切窗：若冻结术法位冷却到期在 1000.5s，即使外层 abilitySlots 清空也精确切在 0.5s
    const savedOuterSlots = runtime.state.abilitySlots
    runtime.actions[0].expedition.phase = CombatExpeditionPhase.Combat
    runtime.actions[0].expedition.playerState = {
      hitpoints: combatStats.maxHitpoints,
      manapoints: combatStats.maxManapoints,
      shield: 0,
      nextAttackAtSeconds: 10,
      attackCount: 0,
      skillCastCount: 0,
      pendingSkillIndex: -1,
      threat: 100,
      threatBonusPoints: 0,
      bonusAbsorptionPoints: 0,
      skillCooldownUntil: null,
      skillCooldowns: [],
      buffs: [],
      respawnAtSeconds: null,
      respawnPolicy: 0,
      respawnTargetIndex: -1,
      respawnDeadlineSeconds: null,
      respawnWaitingUntilSeconds: null,
      traits: [TraitIds.Fufatianming],
      traitLevels: null,
    }
    runtime.actions[0].expedition.enemies = [
      {
        enemyId: testMonsterId,
        pendingAction: null,
        pendingActionDurationSeconds: 0,
        state: {
          hitpoints: 50_000,
          manapoints: 100,
          shield: 0,
          nextAttackAtSeconds: 1.5,
          attackCount: 0,
          skillCastCount: 0,
          pendingSkillIndex: -1,
          threat: 100,
          threatBonusPoints: 0,
          bonusAbsorptionPoints: 0,
          skillCooldownUntil: null,
          skillCooldowns: [],
          buffs: [],
          respawnAtSeconds: null,
          respawnPolicy: 0,
          respawnTargetIndex: -1,
          respawnDeadlineSeconds: null,
          respawnWaitingUntilSeconds: null,
          traits: [],
          traitLevels: null,
        },
      },
    ]
    runtime.state.abilitySlots = [{ abilityId: null, level: 1 }]
    runtime.state.talismanCooldowns = { 'item.stale-talisman': 990, [talisman.id]: 1000.5 }
    const boundaryProbe = prepareResourceBoundaryCore(
      runtime,
      liveCatalog,
      new AssetWallet('p-r41-talisman'),
      ticksFromUnixSeconds(1005),
      new (await import('./simulationState.ts')).SimEventTail(),
      null,
    )
    assert.equal('item.stale-talisman' in (runtime.state.talismanCooldowns ?? {}), false, '过期符箓冷却应被自动裁剪')
    assert.ok(Math.abs(boundaryProbe.plan.stepSeconds - 0.5) < 1e-6, '自然步长必须按波次定格术法槽精确切在 0.5s')
    assert.equal(boundaryProbe.plan.changed, true)

    // 恢复为 Search 1.0s -> Combat 4.0s 同窗推进（总 5.0s）以同时验证防同拍双发与残留 1.2s 阵盘战中续杯
    runtime.state.abilitySlots = savedOuterSlots
    delete runtime.state.talismanCooldowns[talisman.id]
    runtime.actions[0].expedition = {
      ...runtime.actions[0].expedition,
      phase: CombatExpeditionPhase.Search,
      phaseElapsedSeconds: 0,
      phaseDurationSeconds: 1.0,
      playerWaveAbilities: null,
      playerState: null,
      enemies: null,
    }
    const encDef = liveCatalog.encounters.get(realCombatAction.combatEncounterId)
    const origEncMonsters = encDef.monsterIds
    const origEncGroups = encDef.waveGroups
    encDef.monsterIds = [testMonsterId]
    encDef.waveGroups = [[testMonsterId]]
    try {
      const assets = new Map([
        [assetKeyString(talisman.id, ''), 10],
        [assetKeyString(disk.id, ''), 5],
      ])
      const res = advanceSimulationTo(runtime, ticksFromUnixSeconds(1005), liveCatalog, assets)
      const talismanDelta = res.assetDeltas.find(d => d.itemId === talisman.id)?.quantity ?? 0
      assert.equal(talismanDelta, -1, '通用槽与术法位同款符箓在同一冷却周期内只准消耗 1 张，严禁同拍双发')
      assert.ok((runtime.state.talismanCooldowns?.[talisman.id] ?? 0) > 1005)

      const diskDepleted = res.events.find(
        ev => ev.code === 'auto-use.depleted' && ev.message.includes(disk.name),
      )
      const diskRecharged = res.events.find(
        ev => ev.code === 'auto-use.activated' && ev.itemDeltas?.[disk.id] === -1,
      )
      assert.ok(diskDepleted && diskRecharged, '残留 1.2s 阵盘在战中自然边界耗尽时必须即时续杯')
      assert.ok(
        ticksToUnixSeconds(diskRecharged.atTicks) < 1004.5,
        `战中耗尽续杯必须发生在战内自然边界而非拖延至 1005s 窗尾，实际=${ticksToUnixSeconds(diskRecharged.atTicks)}`,
      )

      // 4) 组队结算 applyActionParticipationSettlement：通用槽符箓未到期冷却保高写入 talismanCooldowns，全槽到期时自动删除
      const { applyActionParticipationSettlement } = await import('./partySessionEngine.ts')
      runtime.actions[0].participation = {
        sessionId: 'sess-r41',
        spec: null,
        appliedSequence: 0,
        endsAtUnixSeconds: 2000,
      }
      runtime.state.talismanCooldowns = { [talisman.id]: 1010, 'item.other-talisman': 1002 }
      applyActionParticipationSettlement(
        runtime,
        {
          sessionId: 'sess-r41',
          sequence: 1,
          toTicks: ticksFromUnixSeconds(1005),
          hitpoints: runtime.state.hitpoints,
          manapoints: runtime.state.manapoints,
          regenCarrySeconds: 0,
          skills: { cooldowns: [], castingAbilityId: null, castRemainingSeconds: 0, castCount: 0 },
          buffs: [],
          consumableSlots: [
            {
              group: 'general',
              slotIndex: 0,
              itemId: talisman.id,
              cooldownUntilUnixSeconds: 1025,
              sustainedExpiresAtUnixSeconds: 0,
            },
            {
              group: 'ability',
              slotIndex: 1,
              itemId: 'item.other-talisman',
              cooldownUntilUnixSeconds: 1003,
              sustainedExpiresAtUnixSeconds: 0,
            },
          ],
          expedition: runtime.actions[0].expedition,
          progressSeconds: 0,
          completedRepeats: 0,
          stats: [],
          combatStats: [],
        },
        liveCatalog,
      )
      assert.equal(runtime.state.talismanCooldowns[talisman.id], 1025, '组队通用槽符箓冷却应保高同步至 talismanCooldowns')
      assert.equal('item.other-talisman' in runtime.state.talismanCooldowns, false, '组队全槽已到期的符箓冷却应从 talismanCooldowns 删除')
    } finally {
      encDef.monsterIds = origEncMonsters
      encDef.waveGroups = origEncGroups
    }
  } finally {
    liveCatalog.monsters.delete(testMonsterId)
  }
})


// ── 第 42 轮前端模拟器同构回归（GA-FIX-20261213-20 ~ 23）──
const { selectTargets, addRanhunStacks: r42AddRanhunStacks } = await import('./combatEngine.ts')
const { SimultaneousCombatWave } = await import('./simultaneousWave.ts')

test('GA-FIX-20261213-20/21: catalog 解析 uniqueEffectType 且单人/组队共享冷却与开波级联生效', () => {
  const customRaw = {
    ...catalogJson,
    rawItems: {
      ...catalogJson.rawItems,
      'item.r42-talisman-a': {
        id: 'item.r42-talisman-a',
        name: '甲符',
        category: 'consumable',
        consumable: {
          usableInBars: ['combat'],
          durationSeconds: 0,
          cooldownSeconds: 30,
          uniqueEffectType: 7,
        },
      },
      'item.r42-talisman-b': {
        id: 'item.r42-talisman-b',
        name: '乙符',
        category: 'consumable',
        consumable: {
          usableInBars: ['combat'],
          durationSeconds: 0,
          cooldownSeconds: 30,
          uniqueEffectType: 7,
        },
      },
    },
  }
  const cat = buildGameDataCatalog(customRaw)
  assert.equal(cat.items.get('item.r42-talisman-a')?.consumable?.uniqueEffectType, 7)
  assert.equal(cat.items.get('item.r42-talisman-b')?.consumable?.uniqueEffectType, 7)

  const rbSrc = fs.readFileSync(new URL('./resourceBoundaries.ts', import.meta.url), 'utf8')
  assert.match(rbSrc, /otherConsumable\?\.uniqueEffectType === uniqueEffect/)
  assert.match(rbSrc, /player\.state\.talismanCooldowns\?\.\[slot\.itemId\]/)

  const psSrc = fs.readFileSync(new URL('./partySessionEngine.ts', import.meta.url), 'utf8')
  assert.match(psSrc, /syncMemberConsumableCooldown\(/)
  assert.match(psSrc, /this\.evaluateConsumableCascade\(entryAtTicks\)/)
  assert.match(psSrc, /if \(!ally\.isAlive \|\| remainingSeconds <= 0\) continue/)
  assert.match(psSrc, /if \(remainingSeconds > 0 && unit\.isAlive\)/)
})

test('GA-FIX-20261213-22/23: combatEngine BuffTick 倒地团灭打断读条与 selectTargets 虚拟死亡排除同构', () => {
  const ceSrc = fs.readFileSync(new URL('./combatEngine.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(ceSrc, /deferWipeInterrupt/)
  assert.match(ceSrc, /selectTargets\([\s\S]*?encounter: CombatEncounterState \| null = null/)
  assert.match(ceSrc, /isTargetAlive\(encounter, unit\)/)

  // 1) selectTargets 在同刻波次（SimultaneousCombatWave）中应剔除已虚拟阵亡的目标
  const pStats = createCombatantStats(500, 100, 50, 0.2)
  const eStats = createCombatantStats(200, 50, 20, 0.2)
  const waveEnc = CombatEncounterState.create(
    'r42-select-targets-wave',
    42n,
    { stats: pStats, skills: [] },
    [
      { stats: eStats, skills: [] },
      { stats: eStats, skills: [] },
    ],
    5.0,
    false,
  )
  const wave = new SimultaneousCombatWave(0)
  waveEnc.activeWave = wave
  wave.recordDamage(waveEnc.player, waveEnc.enemies[0], 9999, false)
  assert.equal(waveEnc.enemies[0].hitpoints > 0, true, '波末落账前物理气血仍大于 0')
  assert.equal(wave.isLocallyAlive(waveEnc.enemies[0]), false, '当前出手者视角下 0 号敌怪已虚拟死亡')
  const picked = selectTargets(waveEnc.enemies, 2, 42n, 0n, 0, 20n, false, waveEnc)
  assert.equal(picked.length, 1)
  assert.equal(picked[0], waveEnc.enemies[1])
  waveEnc.activeWave = null

  // 2) BuffTick 导致全员倒地（IsAllAlliesDowned）时，边界末尾倒地相位应立即打断敌方未完成读条
  const wipeEnc = CombatEncounterState.create(
    'r42-bufftick-wipe-interrupt',
    99n,
    { stats: pStats, skills: [] },
    [
      {
        stats: eStats,
        skills: [
          {
            abilityId: 'ability.heavy-slash',
            level: 1,
            triggers: [],
            ability: { id: 'ability.heavy-slash', name: '重斩', castSeconds: 10, cooldownSeconds: 15 },
          },
        ],
      },
    ],
    5.0,
    false,
  )
  wipeEnc.player.hitpoints = 1
  wipeEnc.player.nextAttackAtSeconds = 50
  wipeEnc.enemies[0].pendingSkillIndex = 0
  wipeEnc.enemies[0].nextAttackAtSeconds = 8.0
  r42AddRanhunStacks(wipeEnc.enemies[0], wipeEnc.player, 10, 0, wipeEnc)
  advanceCombatTo(wipeEnc, 1.5)
  assert.equal(wipeEnc.player.isAlive, false)
  assert.equal(wipeEnc.player.respawnAtSeconds, 6.0)
  assert.equal(wipeEnc.enemies[0].pendingSkillIndex, -1, 'BuffTick 全灭倒地后应立即打断敌方未完成吟唱')
})

// ── 第 43 轮前端模拟器同构回归（GA-FIX-20261213-37 / 38）──
const {
  ActionParticipationSessionEngine: R43PartySessionEngine,
  buildActionParticipantSnapshot: r43BuildParticipantSnapshot,
  createActionParticipationSpec: r43CreateParticipationSpec,
} = await import('./partySessionEngine.ts')
const { restoreToState: r43RestoreToState } = await import('./attributeResolver.ts')

test('GA-FIX-20261213-38: hitpoints=0 进入单人或组队推演时兜底抬至 1 HP 存活进场', () => {
  const targetNodeId = parityCases.runCases[0].request.nodeId
  const env = {
    formatVersion: 1,
    gameDataFingerprint: catalog.fingerprint,
    capturedAtUnixSeconds: 1000,
    nodes: Array.from(catalog.worldNodes.keys()).map((nodeId) => ({
      nodeId,
      buildings: [],
      effects: {},
      usages: [],
    })),
  }
  const makeZeroHpMember = (id, name) => {
    const p = createDefaultProfile(catalog)
    p.sourcePlayerId = id
    p.displayName = name
    p.realmLevel = 30
    p.hitpoints = 0
    return p
  }

  const soloRes = runSimulation(
    {
      formatVersion: 1,
      environment: env,
      members: [makeZeroHpMember('51530000-0000-0000-0000-000000004301', '残血独行')],
      nodeId: targetNodeId,
      difficulty: 0,
      durationSeconds: 60,
      seed: '2026121338',
    },
    catalog,
  )
  assert.equal(soloRes.members[0].deaths, 0, '单人 0 血进场应兜底 1 HP 存活开战而非首帧判负')
  assert.ok(soloRes.members[0].normalKills > 0, '单人 0 血进场兜底后应正常击杀怪物')

  const partyRes = runSimulation(
    {
      formatVersion: 1,
      environment: env,
      members: [
        makeZeroHpMember('51530000-0000-0000-0000-000000004302', '残血甲'),
        makeZeroHpMember('51530000-0000-0000-0000-000000004303', '残血乙'),
      ],
      nodeId: targetNodeId,
      difficulty: 0,
      durationSeconds: 60,
      seed: '2026121338',
    },
    catalog,
  )
  assert.equal(partyRes.members[0].deaths, 0, '组队成员甲 0 血快照应兜底 1 HP 存活进场')
  assert.equal(partyRes.members[1].deaths, 0, '组队成员乙 0 血快照应兜底 1 HP 存活进场')
  assert.ok(
    partyRes.members[0].normalKills + partyRes.members[1].normalKills > 0,
    '组队全员 0 血快照兜底 1 HP 后应正常协同击杀怪物',
  )
})

test('GA-FIX-20261213-37: 组队战中复活即时重获在效 300s 阵盘增益，且倒地期间过期的无条件阵盘在复活刻即时唤醒续杯', () => {
  const firstAction = Array.from(catalog.actions.values()).find((a) => a.executionKind !== 'dungeon')
  const targetNodeId = listCombatNodeIds(catalog)[0]
  const customRaw = {
    ...catalogJson,
    rawItems: {
      ...catalogJson.rawItems,
      'item.r43-formation-300': {
        id: 'item.r43-formation-300',
        name: '太初护阵盘',
        category: 'consumable',
        subCategory: 'formation',
        consumable: {
          usableInActionTypes: ['combat'],
          isContinuous: true,
          durationSeconds: 300,
          cooldownSeconds: 0,
          buffs: [
            {
              buffId: 'buff.r43-formation-300',
              name: '太初护阵',
              teamWide: true,
              attackPower: 25,
            },
          ],
        },
      },
      'item.r43-formation-short': {
        id: 'item.r43-formation-short',
        name: '瞬息阵盘',
        category: 'consumable',
        subCategory: 'formation',
        consumable: {
          usableInActionTypes: ['combat'],
          isContinuous: true,
          durationSeconds: 2,
          cooldownSeconds: 0,
          buffs: [
            {
              buffId: 'buff.r43-formation-short',
              name: '瞬息护阵',
              teamWide: true,
              attackPower: 15,
            },
          ],
        },
      },
    },
    monsters: {
      ...catalogJson.monsters,
      'monster.r43-dummy': {
        id: 'monster.r43-dummy',
        name: '木桩傀儡',
        level: 1,
        rank: 'minion',
        budgetCost: 1,
        attackIntervalMilliseconds: 10000,
        weights: { hp: 5000, ad: 0.01 },
      },
    },
    encounters: [
      ...catalogJson.encounters,
      {
        id: 'encounter.r43-dummy',
        name: '木桩试炼',
        minBudget: 1,
        maxBudget: 1,
        maxTotalStrength: 1,
        searchMilliseconds: 1000,
        respawnMilliseconds: 5000,
        playerRespawnMilliseconds: 5000,
        randomSpawns: [{ enemyId: 'monster.r43-dummy', weight: 1, strength: 1 }],
      },
    ],
  }
  const cat = buildGameDataCatalog(customRaw)
  const envNode = { nodeId: targetNodeId, buildings: [], effects: {}, usages: [] }

  // 场景 A：队友甲开战激活 300s 组队阵盘（仅 1 枚库存），队友乙战中阵亡清空 Buff 后复活，立即重获在效阵盘 Buff
  {
    const p0 = createDefaultProfile(cat)
    p0.sourcePlayerId = '51530000-0000-0000-0000-000000004304'
    p0.displayName = '阵师甲'
    p0.realmLevel = 20
    p0.combatAutoUseSlots = [
      {
        actionType: 'combat',
        group: 'general',
        slotIndex: 0,
        itemId: 'item.r43-formation-300',
        quantity: 1,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        conditions: [],
      },
    ]
    const p1 = createDefaultProfile(cat)
    p1.sourcePlayerId = '51530000-0000-0000-0000-000000004305'
    p1.displayName = '前锋乙'
    p1.realmLevel = 20
    p1.respawnPolicy = CombatRespawnPolicy.Immediate

    const s0 = r43RestoreToState(p0, 0, targetNodeId, envNode, cat, 1000)
    const s1 = r43RestoreToState(p1, 1, targetNodeId, envNode, cat, 1000)
    const specA = r43CreateParticipationSpec(
      'action:r43-session-a',
      'encounter.r43-dummy',
      targetNodeId,
      2026121337n,
      1000,
      [r43BuildParticipantSnapshot(s0, cat, 1000), r43BuildParticipantSnapshot(s1, cat, 1000)],
      firstAction.id,
      0,
      0,
    )
    const engineA = R43PartySessionEngine.create(specA, cat, [
      { memberIndex: 0, itemId: 'item.r43-formation-300', variant: '', quantity: 1 },
    ])

    // 跨过 1.0s 寻敌进入战斗：甲消耗唯一 1 枚 300s 阵盘，甲乙同时获得太初护阵
    engineA.advanceTo(ticksFromUnixSeconds(1001.5))
    assert.ok(engineA._battle, '应已进入组队战斗阶段')
    assert.equal(
      engineA._battle.playerAllies[1].buffs.some((b) => b.buffId === 'buff.r43-formation-300'),
      true,
      '开战时队友乙应获得 300s 组队阵盘增益',
    )

    // 令队友乙战中燃魂倒地（死亡清空个人 Buff 列表）
    engineA._battle.playerAllies[1].hitpoints = 1
    r42AddRanhunStacks(engineA._battle.enemies[0], engineA._battle.playerAllies[1], 10, 0.5, engineA._battle)
    engineA.advanceTo(ticksFromUnixSeconds(1002.6))
    assert.equal(engineA._battle.playerAllies[1].isAlive, false, '队友乙应在战中倒地')
    assert.equal(
      engineA._battle.playerAllies[1].buffs.some((b) => b.buffId === 'buff.r43-formation-300'),
      false,
      '倒地瞬间应移除队友乙身上的在效阵盘 Buff',
    )
    const respawnBattleSec = engineA._battle.playerAllies[1].respawnAtSeconds
    assert.ok(respawnBattleSec > 0, '队友乙应登记战中复活时刻')

    // 推进至队友乙复活后 0.1s（战斗仍在继续且 300s 阵盘远未到期）
    engineA.advanceTo(ticksFromUnixSeconds(1001.0 + respawnBattleSec + 0.1))
    assert.equal(engineA._battle.playerAllies[1].isAlive, true, '队友乙应已完成战中复活')
    assert.equal(
      engineA._battle.playerAllies[1].buffs.some((b) => b.buffId === 'buff.r43-formation-300'),
      true,
      '队友乙战中复活当刻应通过 overlaySessionSustained 立即重获仍在生效的 300s 组队阵盘增益',
    )
    const deltasA = engineA.takeAssetDeltas()
    assert.equal(deltasA.length, 1)
    assert.equal(deltasA[0].quantityDelta, -1, '重铺在效阵盘不应额外扣减第 2 枚阵盘')
  }

  // 场景 B：队友乙自身携带无条件短效阵盘（2s），倒地期间旧阵盘到期，复活当刻应由 UnitChannel.Alive 唤醒立即续杯第 2 枚
  {
    const p0 = createDefaultProfile(cat)
    p0.sourcePlayerId = '51530000-0000-0000-0000-000000004306'
    p0.displayName = '护法甲'
    p0.realmLevel = 20

    const p1 = createDefaultProfile(cat)
    p1.sourcePlayerId = '51530000-0000-0000-0000-000000004307'
    p1.displayName = '阵修乙'
    p1.realmLevel = 20
    p1.respawnPolicy = CombatRespawnPolicy.Immediate
    p1.combatAutoUseSlots = [
      {
        actionType: 'combat',
        group: 'general',
        slotIndex: 0,
        itemId: 'item.r43-formation-short',
        quantity: 2,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        conditions: [],
      },
    ]

    const s0 = r43RestoreToState(p0, 0, targetNodeId, envNode, cat, 2000)
    const s1 = r43RestoreToState(p1, 1, targetNodeId, envNode, cat, 2000)
    const specB = r43CreateParticipationSpec(
      'action:r43-session-b',
      'encounter.r43-dummy',
      targetNodeId,
      202612133702n,
      2000,
      [r43BuildParticipantSnapshot(s0, cat, 2000), r43BuildParticipantSnapshot(s1, cat, 2000)],
      firstAction.id,
      0,
      0,
    )
    const engineB = R43PartySessionEngine.create(specB, cat, [
      { memberIndex: 1, itemId: 'item.r43-formation-short', variant: '', quantity: 2 },
    ])

    // 2001.0s 开战，乙消耗第 1 枚瞬息阵盘（2003.0s 到期）
    engineB.advanceTo(ticksFromUnixSeconds(2001.2))
    assert.ok(engineB._battle)
    engineB._battle.playerAllies[1].hitpoints = 1
    r42AddRanhunStacks(engineB._battle.enemies[0], engineB._battle.playerAllies[1], 10, 0.2, engineB._battle)

    // 2002.3s 乙倒地（复活时间约 +5s = 2007.3s），2003.0s 阵盘在乙倒地期间过期
    engineB.advanceTo(ticksFromUnixSeconds(2004.0))
    assert.equal(engineB._battle.playerAllies[1].isAlive, false, '2004.0s 乙仍处于倒地读秒，无法在 2003.0s 到期时续杯')
    const respawnBattleSecB = engineB._battle.playerAllies[1].respawnAtSeconds

    // 推进至乙复活后 0.1s：Alive 唤醒掩码必须立即唤醒乙的无条件阵盘槽补吃第 2 枚
    engineB.advanceTo(ticksFromUnixSeconds(2001.0 + respawnBattleSecB + 0.1))
    assert.equal(engineB._battle.playerAllies[1].isAlive, true)
    const deltasB = engineB.takeAssetDeltas()
    assert.equal(deltasB.length, 1)
    assert.equal(deltasB[0].quantityDelta, -2, '乙复活当刻应由 UnitChannel.Alive 唤醒无条件槽位立即续杯第 2 枚阵盘')
    assert.equal(
      engineB._battle.playerAllies[0].buffs.some((b) => b.buffId === 'buff.r43-formation-short'),
      true,
      '续杯后全队应重新获得瞬息护阵增益',
    )
  }
})

test('TASK-20261215-03：前端模拟器全通用净化、天罡护体单次挡伤、debuff 条件与到期返还气血对齐服务端', () => {
  // 1. 最新配表目录包含三件新通用战斗符丹且准确解析 cleanse 字段
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
  )
  const catalog = buildGameDataCatalog(liveCatalogJson)
  const jingsha = catalog.items.get('item.jingsha-talisman')
  const tiangang = catalog.items.get('item.tiangang-huti-talisman')
  const taiqing = catalog.items.get('item.taiqing-huajie-pill')
  const xueji = catalog.items.get('item.xueji-formation-disk')
  assert.ok(jingsha?.consumable)
  assert.equal(jingsha.consumable.cleanseDebuffCount, 1)
  assert.equal(jingsha.consumable.cleanseAllDebuffs, false)
  assert.ok(tiangang?.consumable)
  assert.ok(taiqing?.consumable)
  assert.equal(taiqing.consumable.cleanseAllDebuffs, true)
  assert.equal(taiqing.consumable.cooldownSeconds, 120)
  assert.equal(taiqing.consumable.currentManaCostRatio, 0.4)
  assert.ok(xueji?.consumable)
  assert.equal(xueji.consumable.isContinuous, true)
  assert.equal(xueji.consumable.durationSeconds, 300)
  assert.equal(catalog.triggerBuffIds.has(BuffIds.Xueji), true)

  // 2. debuff-count / debuff-stacks 求值、唤醒掩码与净化优先级（最高层优先 -> 剩余时长最长 -> 排除环境状态）
  const pStats = createCombatantStats(1_000, 100, 0, 99, 100, 0)
  const eStats = createCombatantStats(10_000, 100, 0, 99, 100, 0)
  const encounter = CombatEncounterState.create(
    'enc-cleanse-block-ts',
    2026121503n,
    { stats: pStats },
    [{ stats: eStats }],
  )
  const player = encounter.player
  const enemy = encounter.enemies[0]

  player.setBuff({
    buffId: BuffIds.KurongJieqi,
    expiresAtSeconds: 999_999,
    stacks: 99,
    name: '枯荣劫气',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  player.setBuff({
    buffId: BuffIds.Mabi,
    expiresAtSeconds: 10,
    stacks: 3,
    name: '麻痹',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.ActionSpeedPoints, value: -15 }],
    statRatios: null,
    sourceUnitId: enemy.id,
  })
  player.setBuff({
    buffId: BuffIds.Leiyin,
    expiresAtSeconds: 25,
    stacks: 5,
    name: '雷印',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.DamageTakenBonusPoints, value: 20 }],
    statRatios: null,
    sourceUnitId: enemy.id,
  })
  player.setBuff({
    buffId: BuffIds.Yehuo,
    expiresAtSeconds: 15,
    stacks: 5,
    name: '业火',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.YehuoBurnPerSecond, value: 0.1 }],
    statRatios: null,
    sourceUnitId: enemy.id,
  })

  const debuffCountCond = [{ dependency: 'self', condition: 'debuff-count', comparator: 'equal', value: 3 }]
  const debuffStacksCond = [{ dependency: 'self', condition: 'debuff-stacks', comparator: 'equal', value: 13 }]
  assert.equal(evaluateTriggers(debuffCountCond, player, enemy, [player], [enemy], 0), true)
  assert.equal(evaluateTriggers(debuffStacksCond, player, enemy, [player], [enemy], 0), true)
  const wakeMask = resolveTriggerListWakeMask(debuffCountCond, false)
  assert.equal((wakeMask.self & UnitChannel.Buff) !== 0, true)

  // 单解先移除 5 层且到期更晚的「雷印」
  assert.deepEqual(player.cleanseDebuffs(1, false), ['雷印'])
  assert.equal(player.countDebuffs(), 2)
  assert.equal(player.countTotalDebuffStacks(), 8)
  // 全解清空剩余 2 个负面，保留环境规则「枯荣劫气」
  assert.equal(player.cleanseDebuffs(0, true).length, 2)
  assert.equal(player.countDebuffs(), 0)
  assert.equal(player.buffStacks(BuffIds.KurongJieqi), 99)

  // 3. 天罡护体单次挡伤：80% 抵挡、上限 200% MaxHP、单次消耗、非直接打击（DoT）不触发不消耗
  player.setBuff({
    buffId: BuffIds.TiangangHuti,
    expiresAtSeconds: 5,
    stacks: 1,
    name: '天罡护体',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.NextHitDamageBlockRatio, value: 0.8 },
      { channel: BuffEffectChannel.NextHitDamageBlockMaxHpRatio, value: 2.0 },
    ],
    statRatios: null,
    sourceUnitId: null,
  })

  const dotRes = applyCombatDamage(encounter, enemy, player, 100, true, false, null, false)
  assert.equal(dotRes.damage, 100)
  assert.equal(player.buffStacks(BuffIds.TiangangHuti), 1, 'DoT 非直接打击不应消耗天罡护体')

  player.hitpoints = 1_000
  player.shield = 10_000
  const bigHitRes = applyCombatDamage(encounter, enemy, player, 10_000, true, false, null, true)
  assert.equal(bigHitRes.damage, 8_000, '1000 血挡 10000 伤：最多挡 200% MaxHP=2000，剩余 8000')
  assert.equal(player.shield, 2_000)
  assert.equal(player.buffStacks(BuffIds.TiangangHuti), 0, '抵挡一次后天罡护体立即消散')

  // 4. 血祭阵全链路（护盾不计、敌我掉血 1:1 叠层、命中最高绝对生命敌方、爆发不回充、单场战斗结束后清空）
  const xjCasterStats = {
    ...createCombatantStats(1_000, 100, 0, 99, 100, 0),
    magicResistance: 0,
    formationDamageBonusPoints: 50,
  }
  const xjFoeAStats = { ...createCombatantStats(500, 10, 0, 99, 100, 0), magicResistance: 0 }
  const xjFoeBStats = { ...createCombatantStats(2_000, 10, 0, 99, 100, 0), magicResistance: 0 }
  const xjEnc = CombatEncounterState.create(
    'enc-xueji-ts',
    2026121504n,
    { stats: xjCasterStats },
    [{ stats: xjFoeAStats }, { stats: xjFoeBStats }],
  )
  const xjCaster = xjEnc.player
  const xjFoeA = xjEnc.enemies[0]
  const xjFoeB = xjEnc.enemies[1]
  xjCaster.setBuff({
    buffId: BuffIds.XuejiFormation,
    expiresAtSeconds: 300,
    stacks: 1,
    name: '血祭阵',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  // 护盾抵挡不叠层
  xjCaster.shield = 500
  applyCombatDamage(xjEnc, xjFoeA, xjCaster, 300)
  assert.equal(xjCaster.buffStacks(BuffIds.Xueji), 0)
  xjCaster.shield = 0
  // 己方 600 + 敌方 400 = 1000（未超 MaxHP 不爆发）
  applyCombatDamage(xjEnc, xjFoeA, xjCaster, 600)
  xjFoeB.hitpoints = 1_900
  applyCombatDamage(xjEnc, xjCaster, xjFoeB, 400)
  assert.equal(xjCaster.buffStacks(BuffIds.Xueji), 1_000)
  assert.equal(xjEnc.derivedEvents, null)
  // 敌 A 掉 100 -> 1100 > 1000 -> 清零并打击绝对生命最高者 xjFoeB（1500 > 400），原始威力 1650 对零抗目标全额生效，且不自充能
  applyCombatDamage(xjEnc, xjCaster, xjFoeA, 100)
  assert.equal(xjCaster.buffStacks(BuffIds.Xueji), 0)
  assert.equal(xjFoeA.hitpoints, 400)
  assert.equal(xjFoeB.hitpoints, 0)
  assert.equal(xjEnc.derivedEvents?.length, 1)
  assert.equal(xjEnc.derivedEvents?.[0].abilityId, 'item.xueji-formation-disk')
  assert.equal(xjEnc.derivedEvents?.[0].targetId, xjFoeB.id)
  const expectedBurst = 1650
  assert.ok(Math.abs((xjEnc.derivedEvents?.[0].damage ?? 0) - expectedBurst) < 1e-9)
  // 单场战斗（波次）结束后自动清空层数（resetOnWave = true，不带入下一波或下一场战斗）
  xjFoeA.hitpoints = 500
  applyCombatDamage(xjEnc, xjCaster, xjFoeA, 250)
  assert.equal(xjCaster.buffStacks(BuffIds.Xueji), 250)
  const xjBuff = xjCaster.buffs.find((b) => b.buffId === BuffIds.Xueji)
  assert.equal(xjBuff?.resetOnWave, true)
  const carried = combatBuffsFromCombatant(xjCaster, 120)
  assert.equal(carried.length, 0)

  // 4. DelayedFlatHealOnExpire：到期时直接精确返还气血并移除状态
  player.hitpoints = 400
  player.setBuff({
    buffId: `${BuffIds.ChangshengReturn}:1`,
    expiresAtSeconds: 2.0,
    stacks: 1,
    name: '长生返元',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [{ channel: BuffEffectChannel.DelayedFlatHealOnExpire, value: 500 }],
    statRatios: null,
    sourceUnitId: null,
  })
  advanceCombatTo(encounter, 2.1)
  assert.equal(player.hitpoints, 900)
  assert.equal(player.buffStacks(BuffIds.ChangshengReturn), 0)
})
test('单人和组队寻怪：阵盘按回复通道计时、同刻回复后耗尽、神行符跨波冻结', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const nodeId = 'node.yunxi-village'
  for (const encounter of live.encounters.values()) {
    encounter.searchSeconds = 10
    encounter.respawnSeconds = 30
  }
  const environment = {
    formatVersion: 1, gameDataFingerprint: live.fingerprint, capturedAtUnixSeconds: 1_700_000_000,
    nodes: [{ nodeId, buildings: [], usages: [], effects: {
      combatHitpointRegen: 0, combatManapointRegen: 0, combatDamageReductionRatio: 0, monsterWeakenRatio: 0,
    } }],
  }
  for (const size of [1, 2]) {
    const simulate = (durationSeconds, remaining) => {
      const members = Array.from({ length: size }, (_, i) => ({
        ...createDefaultProfile(live), displayName: `阵修${i}`, realmLevel: 100, manapoints: durationSeconds > 10 ? 10000 : 0,
        combatAutoUseSlots: ['item.mizong-formation-disk', 'item.juling-formation-disk', 'item.shenxing-talisman']
          .map((itemId, slotIndex) => ({
            itemId, slotIndex, actionType: 'combat', quantity: 1, enabled: true, group: 'general',
            cooldownUntilUnixSeconds: 0, remainingDurationSeconds: [100, remaining, 0][slotIndex],
          })),
        assets: [{ itemId: 'item.shenxing-talisman', variant: '', quantity: 1 }],
      }))
      return runSimulation({ formatVersion: 1, nodeId, difficulty: 0, durationSeconds, seed: '20261127', members, environment }, live).members
    }
    const base = simulate(5, 3)
    const exact = simulate(5, 5)
    const start = simulate(20, 100)
    const end = simulate(26, 100)
    for (let i = 0; i < size; i++) {
      assert.equal(exact[i].phase, 'InitialSearch')
      assert.deepEqual(exact[i].combatAutoUseSlots.map(s => s.remainingDurationSeconds), [100, 0, 0])
      assert.equal(exact[i].manapoints, (base[i].manapoints + 5) * 1.3)
      assert.equal(start[i].phase, 'Search')
      assert.equal(end[i].phase, 'Search')
      const disk = start[i].combatAutoUseSlots[0].remainingDurationSeconds
      assert.ok(disk < 100 && disk > 90)
      assert.equal(end[i].combatAutoUseSlots[0].remainingDurationSeconds, disk)
      assert.equal(end[i].combatAutoUseSlots[1].remainingDurationSeconds, 74)
      const shenxing = m => m.combatBuffCarry.find(b => b.buffId === 'buff.shenxing').remainingSeconds
      assert.equal(shenxing(start[i]), shenxing(end[i]))
    }
  }
})

test('金丹渡劫：单人从指定重数连渡，战败立即停止，历劫不污染角色与后续模拟', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const { JINDAN_PATHS } = await import('./rules.ts')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const nodeId = listCombatNodeIds(live)[0]
  const member = createDefaultProfile(live)
  member.jindanActivePathId = 'jindan.qisha'
  member.jindanPathGrades = { 'jindan.qisha': 1 }
  const request = {
    formatVersion: 1, nodeId, difficulty: 0, seed: '341', durationSeconds: 1, members: [member],
    environment: {
      formatVersion: 1, gameDataFingerprint: live.fingerprint, capturedAtUnixSeconds: 1_700_000_000,
      nodes: [{ nodeId, buildings: [], usages: [], effects: {
        combatHitpointRegen: 0, combatManapointRegen: 0, combatDamageReductionRatio: 0, monsterWeakenRatio: 0,
      } }],
    },
  }
  const initial = structuredClone(request)
  const ordinary = runSimulation(request, live)
  const trial = { pathId: 'jindan.qisha', startWave: 2, failureStacks: 0 }
  assert.throws(() => runSimulation({ ...request, members: [member, member], trial }, live), /仅限单人/)
  for (const invalid of [{ pathId: 'jindan.unknown' }, { startWave: 10 }, { failureStacks: -1 }, { failureStacks: .5 }]) {
    assert.throws(() => runSimulation({ ...request, trial: { ...trial, ...invalid } }, live), /检查道途/)
  }
  const failed = runSimulation({ ...request, trial }, live)
  assert.equal(failed.members[0].waveNumber, 2)
  assert.equal(failed.members[0].deaths, 1)
  assert.equal(failed.members[0].encounters, 1)
  assert.equal(failed.members[0].events.at(-1).code, 'jindan.tribulation.failed')
  assert.equal(failed.simulatedSeconds, failed.members[0].events.at(-1).atUnixSeconds - request.environment.capturedAtUnixSeconds)
  const boosted = runSimulation({ ...request, trial: { ...trial, failureStacks: 4 } }, live)
  assert.ok(boosted.simulatedSeconds > failed.simulatedSeconds)
  assert.equal(JINDAN_PATHS.length, 15)
  for (const { id } of JINDAN_PATHS) {
    const result = runSimulation({ ...request, trial: { ...trial, pathId: id, failureStacks: 1_000_000 } }, live)
    const [self] = result.members
    assert.equal(self.completedRepeats, 1, id)
    assert.equal(self.bossKills, 8, id)
    assert.equal(self.waveNumber, 9, id)
    assert.equal(self.experience, 0)
    assert.deepEqual(self.assetDeltas, [])
    const starts = self.events.filter(e => e.code === 'combat.started')
    const ends = self.events.filter(e => e.code === 'jindan.tribulation.wave_cleared')
    assert.equal(starts[0].atUnixSeconds - request.environment.capturedAtUnixSeconds, 1)
    assert.equal(starts.length, 8)
    for (let i = 1; i < starts.length; i++) assert.equal(starts[i].atUnixSeconds - ends[i - 1].atUnixSeconds, 10)
  }
  assert.deepEqual(request, initial)
  assert.deepEqual(runSimulation(request, live), ordinary)
  assert.deepEqual(runSimulation({ ...request, trial }, live), failed)
})
