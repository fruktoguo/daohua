import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildAvailableLocationGroups,
  canEditQueueEntryLocation,
  filterLocationGroups,
  isActionNodeAllowed,
  isWorldNodePerceived,
  resolveQueueEntryLocation,
} from './queueLocation.ts'

const MAPS = [
  {
    mapId: 'map.qingyun',
    name: '青云仙山',
    description: '',
    backgroundSeed: 1,
    edges: [],
    nodes: [
      {
        nodeId: 'node.yunxi-village',
        name: '云溪村',
        description: '',
        x: 0,
        y: 0,
        cultivationMultiplier: 1,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      },
      {
        nodeId: 'node.herb-valley',
        name: '百草谷',
        description: '',
        x: 10,
        y: 0,
        cultivationMultiplier: 1,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      },
      {
        nodeId: 'node.zongmen.test',
        name: '青云宗驻地',
        description: '',
        x: 15,
        y: 5,
        cultivationMultiplier: 1,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      },
    ],
  },
  {
    mapId: 'map.xingyun',
    name: '星陨异境',
    description: '',
    backgroundSeed: 2,
    edges: [],
    nodes: [
      {
        nodeId: 'node.astral-rift',
        name: '星辰裂隙',
        description: '',
        x: 30,
        y: 0,
        cultivationMultiplier: 1.5,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      },
      {
        nodeId: 'node.xuanyuan-ruins',
        name: '玄元门遗址',
        description: '',
        x: 40,
        y: 0,
        cultivationMultiplier: 2,
        hidden: true,
        requirements: { consciousness: 30 },
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      },
    ],
  },
]

describe('queueLocation 可执行地点过滤与双列搜索逻辑', () => {
  it('按白名单、黑名单与全图规则判定节点可执行性', () => {
    assert.equal(isActionNodeAllowed({ availableNodeIds: ['node.herb-valley'] }, 'node.herb-valley'), true)
    assert.equal(isActionNodeAllowed({ availableNodeIds: ['node.herb-valley'] }, 'node.yunxi-village'), false)
    assert.equal(isActionNodeAllowed({ excludedNodeIds: ['node.yunxi-village'] }, 'node.yunxi-village'), false)
    assert.equal(isActionNodeAllowed({ excludedNodeIds: ['node.yunxi-village'] }, 'node.herb-valley'), true)
    assert.equal(isActionNodeAllowed({}, 'node.astral-rift'), true)
    assert.equal(isActionNodeAllowed(null, 'node.astral-rift'), false)
  })

  it('按隐藏节点神识门槛过滤未感知节点，身处该节点时例外可见', () => {
    const secretNode = MAPS[1].nodes[1]
    assert.equal(isWorldNodePerceived(secretNode, 30, 'node.yunxi-village'), false)
    assert.equal(isWorldNodePerceived(secretNode, 31, 'node.yunxi-village'), true)
    assert.equal(isWorldNodePerceived(secretNode, 5, 'node.xuanyuan-ruins'), true)
  })

  it('构建双列分组时剔除不可执行节点、宗门驻地、未感知隐藏点及空区域', () => {
    // 1. 全图行动 + 低神识：剔除宗门驻地与隐藏遗址
    const allGroups = buildAvailableLocationGroups({
      action: {},
      maps: MAPS,
      consciousnessLevel: 20,
      currentNodeId: 'node.yunxi-village',
    })
    assert.deepEqual(
      allGroups.map(g => ({ mapId: g.mapId, nodes: g.nodes.map(n => n.nodeId) })),
      [
        { mapId: 'map.qingyun', nodes: ['node.yunxi-village', 'node.herb-valley'] },
        { mapId: 'map.xingyun', nodes: ['node.astral-rift'] },
      ],
    )
    assert.equal(allGroups[0].nodes[0].isCurrentWorldNode, true)
    assert.equal(allGroups[0].nodes[1].isCurrentWorldNode, false)

    // 2. 限定采集行动仅在星陨异境存在：青云仙山为空区域自动剔除；高神识露出遗址
    const gatherGroups = buildAvailableLocationGroups({
      action: { availableNodeIds: ['node.astral-rift', 'node.xuanyuan-ruins'] },
      maps: MAPS,
      consciousnessLevel: 35,
      currentNodeId: 'node.yunxi-village',
    })
    assert.deepEqual(
      gatherGroups.map(g => ({ mapId: g.mapId, nodes: g.nodes.map(n => n.nodeId) })),
      [{ mapId: 'map.xingyun', nodes: ['node.astral-rift', 'node.xuanyuan-ruins'] }],
    )
  })

  it('顶部搜索支持按区域名保留整区或按具体地图节点名精准筛选', () => {
    const groups = buildAvailableLocationGroups({
      action: {},
      maps: MAPS,
      consciousnessLevel: 40,
      currentNodeId: 'node.yunxi-village',
    })

    // 命中区域名：保留该区域下全部可执行节点
    const byRegion = filterLocationGroups(groups, '  青云 ')
    assert.equal(byRegion.length, 1)
    assert.equal(byRegion[0].mapId, 'map.qingyun')
    assert.equal(byRegion[0].nodes.length, 2)

    // 命中具体节点名：只保留命中节点与所属区域
    const byNode = filterLocationGroups(groups, '遗址')
    assert.equal(byNode.length, 1)
    assert.equal(byNode[0].mapId, 'map.xingyun')
    assert.deepEqual(byNode[0].nodes.map(n => n.nodeId), ['node.xuanyuan-ruins'])

    // 无匹配：返回空数组
    assert.deepEqual(filterLocationGroups(groups, '不存在的地名'), [])
  })

  it('正确解析队列条目地点摘要并裁决只读/可编辑状态', () => {
    const world = { nodeId: 'node.yunxi-village', locationName: '云溪村' }

    // 赶路行动：显示目的地且不可编辑
    const travelSummary = resolveQueueEntryLocation(
      { actionId: 'world.travel', executionKind: 'travel', travelDestinationNodeId: 'node.astral-rift', anchorNodeId: null, participation: null },
      world,
      MAPS,
    )
    assert.equal(travelSummary.nodeName, '星辰裂隙')
    assert.equal(travelSummary.mapName, '星陨异境')
    assert.equal(canEditQueueEntryLocation(travelSummary, buildAvailableLocationGroups({ action: {}, maps: MAPS, consciousnessLevel: 10 })), false)

    // 组队会话：只读
    const partySummary = resolveQueueEntryLocation(
      { actionId: 'combat.test', executionKind: 'combat-encounter', anchorNodeId: 'node.herb-valley', participation: { sessionId: 's1' } },
      world,
      MAPS,
    )
    assert.equal(partySummary.nodeName, '百草谷')
    assert.equal(canEditQueueEntryLocation(partySummary, buildAvailableLocationGroups({ action: {}, maps: MAPS, consciousnessLevel: 10 })), false)

    // 单点行动已指向该唯一节点：只读；未指定地点时允许点开修复
    const singleGroup = buildAvailableLocationGroups({
      action: { availableNodeIds: ['node.herb-valley'] },
      maps: MAPS,
      consciousnessLevel: 10,
    })
    const pinnedSingle = resolveQueueEntryLocation(
      { actionId: 'gather.special', executionKind: 'timed', anchorNodeId: 'node.herb-valley', participation: null },
      world,
      MAPS,
    )
    assert.equal(canEditQueueEntryLocation(pinnedSingle, singleGroup), false)

    const unsetSingle = resolveQueueEntryLocation(
      { actionId: 'gather.special', executionKind: 'timed', anchorNodeId: null, participation: null },
      world,
      MAPS,
    )
    assert.equal(canEditQueueEntryLocation(unsetSingle, singleGroup), true)
  })

  it('在 en-US 语言态下对双列分组地图/节点名称及空地图回退路径执行完整本地化', async () => {
    const { LOCALES, useI18nStore } = await import('../i18n/index.ts')
    if (!LOCALES.includes('en-US')) LOCALES.push('en-US')
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      new Response(
        [
          'key,zh_source,translation',
          'common.unknownName.location,未知地点,Unknown Location',
          'game.map.map.qingyun.name,青云仙山,Qingyun Immortal Mountain',
          'game.map.map.xingyun.name,星陨异境,Starfall Anomaly',
          'game.node.node.astral-rift.name,星辰裂隙,Astral Rift',
          'game.node.node.herb-valley.name,百草谷,Hundred-Herb Valley',
          'game.node.node.xuanyuan-ruins.name,玄元门遗址,Xuanyuan Sect Ruins',
          'game.node.node.yunxi-village.name,云溪村,Yunxi Village',
          'social.zongmen.residenceLabel,宗门驻地,Sect Grounds',
        ].join('\n'),
      )

    try {
      await useI18nStore.getState().setLocale('en-US')
      const enGroups = buildAvailableLocationGroups({
        action: {},
        maps: MAPS,
        consciousnessLevel: 40,
        currentNodeId: 'node.yunxi-village',
      })
      assert.equal(enGroups[0].mapName, 'Qingyun Immortal Mountain')
      assert.equal(enGroups[0].nodes[0].nodeName, 'Yunxi Village')
      assert.equal(enGroups[0].nodes[1].nodeName, 'Hundred-Herb Valley')
      assert.equal(enGroups[1].mapName, 'Starfall Anomaly')
      assert.equal(enGroups[1].nodes[1].nodeName, 'Xuanyuan Sect Ruins')

      // 搜索筛选在英文译名上生效
      const filteredEn = filterLocationGroups(enGroups, 'ruins')
      assert.equal(filteredEn.length, 1)
      assert.equal(filteredEn[0].nodes[0].nodeId, 'node.xuanyuan-ruins')

      // maps 尚未就绪（空数组）时，仍经 resolveLocalizedEntityName 本地化已知节点、宗门驻地与未知节点
      const emptyMapsResolved = resolveQueueEntryLocation(
        { actionId: 'gather.herb', executionKind: 'timed', anchorNodeId: 'node.herb-valley', participation: null },
        { nodeId: 'node.yunxi-village', locationName: '云溪村' },
        [],
      )
      assert.equal(emptyMapsResolved.nodeName, 'Hundred-Herb Valley')

      const zongmenFallback = resolveQueueEntryLocation(
        {
          actionId: 'cultivate.qi',
          executionKind: 'timed',
          anchorNodeId: 'node.zongmen.00000000-0000-0000-0000-000000000001',
          participation: null,
        },
        { nodeId: 'node.zongmen.00000000-0000-0000-0000-000000000001', locationName: '宗门驻地' },
        [],
      )
      assert.equal(zongmenFallback.nodeName, 'Sect Grounds')

      const retiredNodeFallback = resolveQueueEntryLocation(
        { actionId: 'gather.old', executionKind: 'timed', anchorNodeId: 'node.retired-legacy', participation: null },
        { nodeId: 'node.yunxi-village', locationName: '云溪村' },
        [],
      )
      assert.equal(retiredNodeFallback.nodeName, 'Unknown Location')
    } finally {
      globalThis.fetch = originalFetch
      await useI18nStore.getState().setLocale('zh-CN')
    }
  })
})
