import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const [
  { resolveQueueActionName, resolveWorldLocationName, localizeActionDisplayText },
  { resolveLocalizedEntityName },
  { localizeTriggerBuffs, localizeWorldState },
  { resolveTriggerBuffName },
  { getT, LOCALES, useI18nStore },
  { resolveCommandResultNotice },
] = await Promise.all([
  import('./ids.ts'),
  import('./entityNames.ts'),
  import('./catalogLocalization.ts'),
  import('./format.ts'),
  import('../i18n/index.ts'),
  import('../network/gameClient.ts'),
])

test('运行态中文快照在英文态复用现有实体译名，语言切换后仍保留权威原值', async () => {
  const csv = fs.readFileSync(path.join(root, 'frontend/public/locales/en-US.csv'), 'utf8')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(csv)
  // Node 取证没有 Vite 的构建期 CSV 注册表；显式注册仓库现有英文实包。
  LOCALES.push('en-US')
  const entry = Object.freeze({ actionId: 'explore.gather-ningxue-grass', actionName: '采摘 凝气草' })
  const world = Object.freeze({ mapId: 'map.qingyun-mountains', nodeId: 'node.yunxi-village', locationName: '云溪村' })
  try {
    assert.equal(resolveQueueActionName(entry), '采摘 凝气草')
    assert.equal(resolveWorldLocationName(world), '云溪村')
    await useI18nStore.getState().setLocale('en-US')
    assert.equal(resolveQueueActionName(entry), 'Gather: Qi-Condensing Grass')
    assert.equal(resolveWorldLocationName(world), 'Yunxi Village')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'enemy.wood-spirit', '木灵'), 'Wood Spirit')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'player.test', '木灵'), '木灵')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'formation.juling', '聚灵'), 'Spirit-Gathering')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.ranhun', '燃烧'), 'Burning')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.xuyi', '蓄意'), 'Haymaker')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.cantian-jueyi', '参天决意'), 'Sky-Reaching Resolve')
    assert.notEqual(resolveLocalizedEntityName(getT(), 'buff', 'ability-buff:item.zhixue-powder'), 'Unknown Status')
    assert.equal(resolveTriggerBuffName('buff.unregistered-test'), 'Unknown Status')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'break', '破招'), 'Break')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'parry', '化解'), 'Parry')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'crit', '暴击'), 'Crit')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'dodge', '闪避'), 'Dodge')
    const localizedBuffs = localizeTriggerBuffs([{ buffId: 'buff.ranhun', name: '燃烧' }], getT())
    assert.equal(localizedBuffs[0].name, 'Burning')
    const rawWorldState = Object.freeze({
      mapId: 'map.qingyun-mountains',
      nodeId: 'node.yunxi-village',
      edgeId: null,
      edgeProgress: 0,
      x: 0,
      y: 0,
      locationName: '云溪村',
      cultivationMultiplier: 1,
      availableActionIds: [],
      encounterIds: [],
      npcs: [{ entityId: 'npc.village-chief', name: '云溪老村长', description: '村长', effect: '指引' }],
      buildings: [],
      monsters: [{ monsterId: 'enemy.wood-spirit', name: '木灵', level: 1, tier: 1, rank: 'normal', budgetCost: 1, maxHitpoints: 100, physicalAttack: 10, armor: 0, drops: [] }],
      teleportAnchorSlots: 1,
      teleportAnchors: [
        Object.freeze({
          slotIndex: 0,
          nodeId: 'node.yunxi-village',
          nodeName: '云溪村',
          mapId: 'map.qingyun-mountains',
          inscribedAtUnixSeconds: 1_796_638_769,
        }),
      ],
    })
    const enWorld = localizeWorldState(rawWorldState, getT())
    assert.equal(enWorld.locationName, 'Yunxi Village')
    assert.equal(enWorld.monsters[0].name, 'Wood Spirit')
    assert.equal(enWorld.teleportAnchors[0].nodeName, 'Yunxi Village')
    assert.equal(rawWorldState.teleportAnchors[0].nodeName, '云溪村')

    // 命石成功通知与命令错误码在 en-US 下必须映射为英文，不泄露后端硬编码中文
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已将「云溪村」刻印至命石。',
        data: { mingshi: { mode: 'inscribe', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      'Inscribed "Yunxi Village" onto your Fate Stone.',
    )
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已借助命石瞬息传送至「云溪村」。',
        data: { mingshi: { mode: 'teleport', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      'Teleported to "Yunxi Village" via Fate Stone.',
    )

    const errorCodes = [
      'IN_COMBAT',
      'TELEPORT_ANCHOR_EMPTY',
      'COOLDOWN_ACTIVE',
      'ALREADY_AT_TARGET',
      'WRONG_LOCATION',
      'SLOT_LOCKED',
      'INSUFFICIENT_RESOURCE',
      'CONSCIOUSNESS_TOO_LOW',
      'NODE_ACTION_UNAVAILABLE',
      'IN_PARTY_EXPEDITION',
      'NODE_NOT_FOUND',
      'ACTION_NOT_FOUND',
      'STATE_VERSION_CONFLICT',
    ]
    for (const code of errorCodes) {
      const enMsg = resolveCommandResultNotice({
        succeeded: false,
        code,
        message: '后端中文错误提示',
        data: null,
      })
      assert.ok(enMsg && !/[\u4e00-\u9fff]/.test(enMsg), `错误码 ${code} 在 en-US 下不应残留中文: ${enMsg}`)
    }
    assert.equal(
      localizeActionDisplayText('Crusade: Qingyun Immortal Mountain', world, [{ mapId: world.mapId, name: 'Qingyun Immortal Mountain' }]),
      'Crusade: Yunxi Village',
    )
    assert.equal(resolveWorldLocationName({ nodeId: null, locationName: '途中状态' }), '途中状态')
    assert.equal(resolveWorldLocationName({ nodeId: null, locationName: '旅途中' }), 'Traveling')
    assert.equal(resolveWorldLocationName({ nodeId: 'node.zongmen.00000000-0000-0000-0000-000000000001', locationName: '宗门驻地' }), 'Sect Grounds')
    assert.equal(resolveLocalizedEntityName(getT(), 'location', 'node.zongmen.00000000-0000-0000-0000-000000000001'), 'Sect Grounds')
    assert.equal(resolveQueueActionName({ actionId: 'action.retired', actionName: 'action.retired' }), 'Unknown Action')
    assert.equal(entry.actionName, '采摘 凝气草')
    assert.equal(world.locationName, '云溪村')
    await useI18nStore.getState().setLocale('zh-CN')
    assert.equal(resolveQueueActionName(entry), '采摘 凝气草')
    assert.equal(resolveWorldLocationName(world), '云溪村')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'enemy.wood-spirit', '木灵'), '木灵')
    assert.equal(localizeWorldState(rawWorldState, getT()).monsters[0].name, '木灵')
    assert.equal(localizeWorldState(rawWorldState, getT()).teleportAnchors[0].nodeName, '云溪村')
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已借助命石瞬息传送至「云溪村」。',
        data: { mingshi: { mode: 'teleport', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      '已借助命石瞬息传送至「云溪村」。',
    )
    assert.equal(resolveTriggerBuffName('buff.unregistered-test'), '未知状态')
  } finally {
    globalThis.fetch = originalFetch
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('第22轮前端静态契约：MingshiModal/ForumPostEditorModal 订阅降噪与全仓无兜底 CSS 变量完整性', () => {
  const mingshiSrc = fs.readFileSync(path.join(root, 'frontend/src/components/MingshiModal.tsx'), 'utf8')
  assert.ok(mingshiSrc.includes('selectIsPlayerInCombat'), 'MingshiModal 必须复用布尔选择器 selectIsPlayerInCombat')
  assert.ok(mingshiSrc.includes('useGameStore.getState()'), 'MingshiModal 必须通过 getState() 按需估算服务器时钟')
  assert.ok(mingshiSrc.includes('visibilitychange'), 'MingshiModal 冷却定时器必须感知页面可见性')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.world\s*\)/.test(mingshiSrc), '禁止整块订阅 state.world')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.queue\s*\)/.test(mingshiSrc), '禁止整块订阅 state.queue')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.duel\s*\)/.test(mingshiSrc), '禁止整块订阅 state.duel')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.serverTimeUnixSeconds\s*\)/.test(mingshiSrc), '禁止高频订阅 serverTimeUnixSeconds')

  const editorSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ForumPostEditorModal.tsx'), 'utf8')
  assert.ok(/if\s*\(\s*!open\s*\)\s*return\s+null/.test(editorSrc), 'ForumPostEditorModal 关闭态必须短路返回 null')
  assert.ok(editorSrc.includes('AbortError'), 'ForumPostEditorModal 上传必须忽略 AbortError')
  assert.ok(editorSrc.includes('IMAGE_TOO_LARGE'), 'ForumPostEditorModal 上传必须本地化 IMAGE_TOO_LARGE')

  // 扫描全仓所有 CSS 文件中的无 fallback var(--foo)，除 4 个行内 JSX 动态样式变量外必须全部有定义
  const walkCss = dir =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? walkCss(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : [],
    )
  const cssFiles = walkCss(path.join(root, 'frontend/src'))
  const definedVars = new Set(['--count', '--hand-zone', '--i', '--realm-accent'])
  const noFallbackRefs = []
  for (const file of cssFiles) {
    const clean = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) definedVars.add(m[1])
    for (const m of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
      noFallbackRefs.push({ token: m[1], file: path.relative(root, file) })
    }
  }
  const missing = noFallbackRefs.filter(r => !definedVars.has(r.token))
  assert.deepEqual(missing, [], `发现未定义的无 fallback CSS 自定义属性: ${JSON.stringify(missing)}`)
})
