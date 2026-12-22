import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

const [
  { resolvePartyLinkDisplay },
  { getOccupiedEquipmentCounts },
  { selectTarget },
  { CombatEncounterState },
  { SimultaneousCombatWave },
  { createCombatantStats },
  { buildSimulatorEventRichLookup, formatSimulatorEventRichMessage },
  { getT, LOCALES, useI18nStore },
  { decodePlayerSnapshotDeltaDto },
  { ApiValidationError, loadAllConfigsFromDir, loadSingleConfigFromDir, validateOmittedCategorySubfiles },
] = await Promise.all([
  import('../game/entityNames.ts'),
  import('../game/ids.ts'),
  import('../game/simulator/engine/combatEngine.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/simultaneousWave.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('../game/simulator/simulatorEventMarkup.ts'),
  import('../i18n/index.ts'),
  import('../network/snapshot.ts'),
  import('../../../tools/config-editor/vite.config.ts'),
])

test('combatEngine.selectTarget：同刻波次内尊重虚拟存活态（已致死但尚未落账的目标不再被重抽选中）', () => {
  const stats = createCombatantStats(50, 50, 10, 1.0)
  const encounter = CombatEncounterState.createAllied(
    'wave-select-target',
    12345n,
    [{ stats, skills: [] }],
    0,
    [{ stats, skills: [] }, { stats, skills: [] }],
  )
  const [foeA, foeB] = encounter.enemies

  const wave = new SimultaneousCombatWave(0)
  // 在同刻波次内对 foeA 记入致命待结算伤害：foeA.isAlive 仍为 true，但虚拟存活态已为 false
  wave.recordDamage(encounter.player, foeA, 60, false)
  assert.equal(foeA.isAlive, true)
  assert.equal(wave.isLocallyAlive(foeA), false)

  encounter.activeWave = wave
  for (let count = 0; count < 8; count++) {
    const picked = selectTarget([foeA, foeB], encounter.seed, 0n, count, 16n, true, encounter)
    assert.equal(picked, foeB, '虚拟已阵亡单位不得在同刻波次目标抽取中被选中')
  }
})

test('simulatorEventMarkup：纯文本战报日志无损升级为富文本胶囊且对既有标记保持幂等', () => {
  const lookup = buildSimulatorEventRichLookup({
    items: [
      { itemId: 'item.leiji-talisman', name: '雷击符' },
      { itemId: 'item.beast-hide', name: '兽皮' },
    ],
    equipment: [{ equipmentId: 'equipment.qingfeng-sword', name: '青锋剑' }],
    encounters: [
      {
        encounterId: 'encounter.twilight-pass',
        name: '暮色山口',
        enemies: [
          { enemyId: 'monster.iron-bear', name: '铁甲熊' },
          { enemyId: 'monster.demon-hare', name: '魔化野兔' },
        ],
      },
    ],
    actions: [{ id: 'combat.hunt-qi-beast', name: '除魔讨伐' }],
  })

  assert.equal(
    formatSimulatorEventRichMessage(
      {
        atUnixSeconds: 10,
        code: 'combat.started',
        message: '遭遇妖兽：铁甲熊、魔化野兔。',
      },
      lookup,
    ),
    '遭遇妖兽：{{enemy:monster.iron-bear|铁甲熊}}、{{enemy:monster.demon-hare|魔化野兔}}。',
  )

  assert.equal(
    formatSimulatorEventRichMessage(
      {
        atUnixSeconds: 12,
        code: 'auto-use.activated',
        message: '自动使用 雷击符，造成 112.31 点伤害（暴击）。',
      },
      lookup,
    ),
    '自动使用 {{item:item.leiji-talisman|雷击符}}，造成 112.31 点伤害（{{mechanic:crit|暴击}}）。',
  )

  assert.equal(
    formatSimulatorEventRichMessage(
      {
        atUnixSeconds: 15,
        code: 'action.completed',
        actionId: 'combat.hunt-qi-beast',
        message: '除魔讨伐',
        itemDeltas: { 'equipment.qingfeng-sword': 1, 'item.beast-hide': 2 },
      },
      lookup,
    ),
    '完成行动 {{action:combat.hunt-qi-beast|除魔讨伐}}，获得 {{item:equipment.qingfeng-sword|青锋剑|1}}、{{item:item.beast-hide|兽皮|2}}',
  )

  const preTagged = '你施放 {{ability:ability.lianhuan|连环}}，对 {{enemy:monster.iron-bear|铁甲熊}} 造成 99 点伤害（{{mechanic:crit|暴击}}）。'
  assert.equal(
    formatSimulatorEventRichMessage({ atUnixSeconds: 16, code: 'combat.skill', message: preTagged }, lookup),
    preTagged,
  )
})

test('config-editor vite 存储层：损坏 JSON 或非数组子配表严格 fail-closed 500 并拒绝覆盖损坏文件', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'daohua-cfg-test-'))
  try {
    await fs.writeFile(
      path.join(tempDir, 'manifest.json'),
      JSON.stringify({ schemaVersion: 1, contentVersion: 'test' }),
      'utf8',
    )
    await fs.mkdir(path.join(tempDir, 'items'), { recursive: true })
    // 1. 写入非数组顶层对象的分类子文件
    await fs.writeFile(path.join(tempDir, 'items', 'bad-shape.json'), '{"id":"item.bad"}', 'utf8')

    await assert.rejects(
      () => loadAllConfigsFromDir(tempDir),
      (err) => err instanceof ApiValidationError && err.status === 500,
    )
    await assert.rejects(
      () => loadSingleConfigFromDir('items.json', tempDir),
      (err) => err instanceof ApiValidationError && err.status === 500,
    )
    await assert.rejects(
      () => validateOmittedCategorySubfiles('items', {}, tempDir),
      (err) => err instanceof ApiValidationError && err.status === 500,
    )

    // 2. 写入损坏的 JSON 子文件
    await fs.writeFile(path.join(tempDir, 'items', 'bad-shape.json'), '[{"id": broken', 'utf8')
    await assert.rejects(
      () => loadAllConfigsFromDir(tempDir),
      (err) => err instanceof ApiValidationError && err.status === 500,
    )
    await assert.rejects(
      () => validateOmittedCategorySubfiles('items', {}, tempDir),
      (err) => err instanceof ApiValidationError && err.status === 500,
    )
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('decodePlayerSnapshotDeltaDto：loadout 仅经验跳变时复用 prevCombat.presets 与 prevCombat.techniqueExperiences 引用', async () => {
  const presetObj = {
    id: 'preset-hunt-1',
    name: '讨伐一套',
    config: {
      fabaoEnhancementLevel: 0, fabaoItemId: '', jindanThreshold: 50, fabaoThreshold: 60, fabaoEnabled: true,
      equipment: [{ slot: 'weapon', itemId: 'equipment.qingfeng-sword', enhancementLevel: 3 }],
      abilitySlots: ['ability.heavy-slash', null, null, null, null],
      traitIds: ['trait.jinshen'],
      autoUseSlots: [
        {
          actionType: 'combat',
          group: 'potion',
          slotIndex: 0,
          itemId: 'item.huiqi-pill',
          quantity: 10,
          enabled: true,
        },
      ],
    },
  }
  const prevPresets = [presetObj]
  const prevTechniqueExp = { alchemy: 120, forging: 80 }
  const current = {
    playerId: 'player-r34',
    name: '道友',
    combat: {
      staminaLevel: 10,
      meridiansLevel: 10,
      attackLevel: 12,
      boneLevel: 9,
      agilityLevel: 11,
      consciousnessLevel: 10,
      staminaExp: 5.2,
      meridiansExp: 3.1,
      attackExp: 14.0,
      boneExp: 1.0,
      agilityExp: 2.0,
      consciousnessExp: 4.0,
      abilitySlots: [{ abilityId: 'ability.heavy-slash', level: 3 }],
      equipment: [{ itemId: 'equipment.qingfeng-sword', enhancementLevel: 3 }],
      learnedAbilityIds: ['ability.heavy-slash'],
      abilityExperiences: { 'ability.heavy-slash': 100 },
      techniqueExperiences: prevTechniqueExp,
      abilityTriggers: {},
      consumableTriggers: {},
      presets: prevPresets,
    },
  }

  const patch = await decodePlayerSnapshotDeltaDto(
    {
      playerId: 'player-r34',
      stateVersion: 42,
      lastSimulatedAt: '2026-12-10T12:00:05Z',
      changedSections: [
        {
          section: 'loadout',
          schemaVersion: 60,
          minReaderSchemaVersion: 1,
          data: {
            coreAttributes: {
              staminaLevel: 10,
              meridiansLevel: 10,
              attackLevel: 12,
              boneLevel: 9,
              agilityLevel: 11,
              consciousnessLevel: 10,
              staminaExp: 6.75,
              meridiansExp: 3.1,
              attackExp: 15.5,
              boneExp: 1.0,
              agilityExp: 2.0,
              consciousnessExp: 4.0,
            },
            abilitySlots: [{ abilityId: 'ability.heavy-slash', level: 3 }],
            equipment: [{ itemId: 'equipment.qingfeng-sword', enhancementLevel: 3 }],
            learnedAbilityIds: ['ability.heavy-slash'],
            abilityExperiences: { 'ability.heavy-slash': 125 },
            techniqueExperiences: { alchemy: 120, forging: 80 },
            abilityTriggers: {},
            consumableTriggers: {},
            presets: [structuredClone(presetObj)],
          },
        },
      ],
    },
    current,
  )

  assert.equal(patch.combat.staminaExp, 6.75)
  assert.equal(patch.combat.abilityExperiences['ability.heavy-slash'], 125)
  assert.equal(Object.is(patch.combat.presets, prevPresets), true, 'presets 数组引用必须保活复用')
  assert.equal(Object.is(patch.combat.presets[0], presetObj), true, '未变 preset 条目对象引用必须保活复用')
  assert.equal(Object.is(patch.combat.techniqueExperiences, prevTechniqueExp), true, 'techniqueExperiences 引用必须保活复用')
})

test('getOccupiedEquipmentCounts：非空穿戴数组与空数组 [] 交替调用保持各自 Map 的 Object.is 引用稳定', () => {
  const equipped = [{ itemId: 'equipment.qingfeng-sword', enhancementLevel: 4 }]
  const emptyEquipped = []
  const queue = []

  const firstEquippedMap = getOccupiedEquipmentCounts(equipped, queue)
  const firstEmptyMap = getOccupiedEquipmentCounts(emptyEquipped, queue)
  const secondEquippedMap = getOccupiedEquipmentCounts(equipped, queue)
  const secondEmptyMap = getOccupiedEquipmentCounts(emptyEquipped, queue)

  assert.equal(Object.is(firstEquippedMap, secondEquippedMap), true, '交替调用后非空穿戴数组缓存不得被空数组驱逐')
  assert.equal(Object.is(firstEmptyMap, secondEmptyMap), true, '交替调用后空穿戴数组缓存不得被非空数组驱逐')
  assert.equal(firstEquippedMap.get('equipment.qingfeng-sword#4'), 1)
  assert.equal(firstEmptyMap.size, 0)
})

test('PartyLinkCard (resolvePartyLinkDisplay)：en-US 下宗门驻地、未知地图节点、空队名与空 activityKind 本地化兜底且零裸键泄漏', async () => {
  const csv = await fs.readFile(path.join(process.cwd(), 'frontend/public/locales/en-US.csv'), 'utf8')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(csv)
  if (!LOCALES.includes('en-US')) LOCALES.push('en-US')
  try {
    await useI18nStore.getState().setLocale('en-US')
    const t = getT()
    const maps = [
      {
        mapId: 'map.qingyun-mountains',
        name: '青云山脉',
        nodes: [{ nodeId: 'node.yunxi-village', name: '云溪村' }],
      },
    ]

    const zongmenDisplay = resolvePartyLinkDisplay(
      t,
      { name: '   ', activityKind: '', nodeId: 'node.zongmen.550e8400-e29b-41d4-a716-446655440000' },
      maps,
    )
    assert.ok(!zongmenDisplay.nodeName.startsWith('node.'), `不得裸露 node.* ID: ${zongmenDisplay.nodeName}`)
    assert.ok(!zongmenDisplay.activityLabel.startsWith('social.activity.'), `不得裸露词条键: ${zongmenDisplay.activityLabel}`)
    assert.ok(!/[\u4e00-\u9fff]/.test(zongmenDisplay.nodeName), `en-US 宗门驻地不得残留中文: ${zongmenDisplay.nodeName}`)
    assert.ok(!/[\u4e00-\u9fff]/.test(zongmenDisplay.partyTitle), `en-US 空队名兜底不得残留中文: ${zongmenDisplay.partyTitle}`)
    assert.ok(!/[\u4e00-\u9fff]/.test(zongmenDisplay.activityLabel), `en-US 空活动兜底不得残留中文: ${zongmenDisplay.activityLabel}`)

    const unknownNodeDisplay = resolvePartyLinkDisplay(
      t,
      { name: 'Hunt Team', activityKind: 'nonexistent-kind', nodeId: 'node.retired-secret-realm' },
      maps,
    )
    assert.equal(unknownNodeDisplay.partyTitle, 'Hunt Team')
    assert.ok(!unknownNodeDisplay.nodeName.startsWith('node.'), `未知节点不得裸露 node.* ID: ${unknownNodeDisplay.nodeName}`)
    assert.ok(!unknownNodeDisplay.activityLabel.startsWith('social.activity.'), `未知活动不得裸露词条键: ${unknownNodeDisplay.activityLabel}`)
    assert.ok(!/[\u4e00-\u9fff]/.test(unknownNodeDisplay.nodeName), `en-US 未知地点兜底不得残留中文: ${unknownNodeDisplay.nodeName}`)
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
    globalThis.fetch = originalFetch
  }
})
