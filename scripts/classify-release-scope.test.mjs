import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyChanges, extractRemovedCatalogIds } from './classify-release-scope.mjs'

const baseCommon = {
  baseRev: '1111111111111111111111111111111111111111',
  baseCommitReachable: true,
  targetDbSchema: 72,
  targetSectionSchema: 51,
  remoteDbSchema: 72,
  remoteSectionMin: 51,
  remoteSectionMax: 51,
  hotMountReady: true,
  requestedMode: 'auto',
}

test('纯前端修改且热更卷已就绪 -> 命中 L0 fast 零停机静态热更，跳过备份/odin/HD包/Caddy', () => {
  const plan = classifyChanges({
    ...baseCommon,
    changedFiles: [
      { path: 'frontend/src/components/MarketPanel.tsx', added: 25, deleted: 8 },
      { path: 'frontend/src/styles/market.css', added: 10, deleted: 2 },
    ],
  })
  assert.equal(plan.tier, 'fast')
  assert.equal(plan.deployStrategy, 'web-hot')
  assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --frontend --quick')
  assert.equal(plan.needBackup, false)
  assert.equal(plan.needOdin, false)
  assert.equal(plan.needHdPack, false)
  assert.equal(plan.needCaddy, false)
})

test('构建上下文和发布脚本改动必须走容器门禁', () => {
  for (const path of ['.dockerignore', 'scripts/docker-build-prod.sh', 'scripts/release-prod.sh']) {
    const plan = classifyChanges({ ...baseCommon, changedFiles: [{ path, added: 1, deleted: 1 }] })
    assert.equal(plan.tier, 'full', path)
    assert.equal(plan.deployStrategy, 'container', path)
    assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --full', path)
  }
})

test('纯前端修改但远端尚未挂载 /app/host-static -> 自动降级 L1 quick 激活容器挂载底座', () => {
  const plan = classifyChanges({
    ...baseCommon,
    hotMountReady: false,
    changedFiles: [{ path: 'frontend/src/App.tsx', added: 4, deleted: 1 }],
  })
  assert.equal(plan.tier, 'quick')
  assert.equal(plan.deployStrategy, 'container')
  assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --frontend --quick')
  assert.equal(plan.needOdin, false)
  assert.equal(plan.needBackup, false)
})

test('纯前端加新物品图标 -> 命中 L0 fast 且自动开启 needHdPack=true', () => {
  const plan = classifyChanges({
    ...baseCommon,
    changedFiles: [
      { path: 'frontend/src/assets/items/sword.webp', added: 0, deleted: 0, binary: true },
      { path: 'art/items/sword.png', added: 0, deleted: 0, binary: true },
    ],
  })
  assert.equal(plan.tier, 'fast')
  assert.equal(plan.needHdPack, true)
  assert.equal(plan.needOdin, false)
})

test('配表数值微调（无删 ID） -> 命中 L1 quick，开启 needOdin（指纹变动），跳过备份与单测', () => {
  const plan = classifyChanges({
    ...baseCommon,
    changedFiles: [{ path: 'config/game-data/equipment/tier1.json', added: 12, deleted: 12 }],
    removedCatalogIds: [],
  })
  assert.equal(plan.tier, 'quick')
  assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --quick')
  assert.equal(plan.needOdin, true)
  assert.equal(plan.needBackup, false)
  assert.equal(plan.smokeLevel, 'light')
})

test('轻量纯 Server 接口修改 -> 命中 L1 quick，且因未触碰 Domain/Ecs 自动跳过 odin 与前端打包', () => {
  const plan = classifyChanges({
    ...baseCommon,
    changedFiles: [{ path: 'src/Server/Clean/Social/GuideRuntime.cs', added: 18, deleted: 5 }],
  })
  assert.equal(plan.tier, 'quick')
  assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --backend --quick')
  assert.equal(plan.needOdin, false)
  assert.equal(plan.needBackup, false)
})

test('配表净删除既有资产 ID 或大规模后端改动 -> 自动升入 L2 standard 跑单测与逻辑备份', () => {
  const diffText = [
    '-  "id": "equipment.old-boots",',
    '-  "id": "item.moved-herb",',
    '+  "id": "equipment.new-boots",',
    '+  "id": "item.moved-herb",',
  ].join('\n')
  const removed = extractRemovedCatalogIds(diffText)
  assert.deepEqual(removed, ['equipment.old-boots'])

  const catalogPlan = classifyChanges({
    ...baseCommon,
    changedFiles: [{ path: 'config/game-data/equipment/boots.json', added: 5, deleted: 5 }],
    removedCatalogIds: removed,
  })
  assert.equal(catalogPlan.tier, 'standard')
  assert.equal(catalogPlan.needBackup, true)
  assert.equal(catalogPlan.verifyCmd, 'bash scripts/verify.sh')

  const largeCsPlan = classifyChanges({
    ...baseCommon,
    changedFiles: [{ path: 'src/Domain/Combat/CombatFormula.cs', added: 95, deleted: 40 }],
  })
  assert.equal(largeCsPlan.tier, 'standard')
  assert.equal(largeCsPlan.needOdin, true)
})

test('触及数据库 Schema 或远端库版本落后 -> 自动升入 L3 full 全量门禁与双层烟测', () => {
  const plan = classifyChanges({
    ...baseCommon,
    remoteDbSchema: 71,
    changedFiles: [
      { path: 'src/Server/Clean/PostgresSchema.cs', added: 15, deleted: 2 },
      { path: 'migrations/0072_v71_to_v72.sql', added: 20, deleted: 0 },
    ],
  })
  assert.equal(plan.tier, 'full')
  assert.equal(plan.verifyCmd, 'bash scripts/verify.sh --full')
  assert.equal(plan.needBackup, true)
  assert.equal(plan.smokeLevel, 'full')
})

test('安全硬护栏：含后端改动时强制传 --mode fast 必须抛错；含 Schema 漂移传 --mode quick 仍强制保留备份', () => {
  assert.throws(
    () =>
      classifyChanges({
        ...baseCommon,
        requestedMode: 'fast',
        changedFiles: [{ path: 'src/Server/Program.cs', added: 2, deleted: 1 }],
      }),
    /安全护栏拦截/
  )

  const forcedQuickWithDrift = classifyChanges({
    ...baseCommon,
    remoteDbSchema: 71,
    requestedMode: 'quick',
    changedFiles: [{ path: 'src/Server/Clean/PostgresSchema.cs', added: 2, deleted: 2 }],
  })
  assert.equal(forcedQuickWithDrift.tier, 'quick')
  assert.equal(forcedQuickWithDrift.needBackup, true)
})

test('GA-FIX-20261212-41: 分部核心 ECS/战斗/社交文件命中 L2 升级，且 DataTool/LoadTests 不计入后端运行时与 C# 变更量', () => {
  const partialCorePlan = classifyChanges({
    ...baseCommon,
    changedFiles: [
      { path: 'src/Ecs/Systems/ActionExecutionRules.Timed.cs', added: 30, deleted: 15 },
    ],
  })
  assert.equal(partialCorePlan.tier, 'standard', '分部核心规则文件超 40 行变更必须升入 L2 standard 跑单测')
  assert.equal(partialCorePlan.needOdin, true)

  const partialSocialPlan = classifyChanges({
    ...baseCommon,
    changedFiles: [
      { path: 'src/Server/Clean/Social/SocialRuntime.Zongmen.cs', added: 35, deleted: 12 },
    ],
  })
  assert.equal(partialSocialPlan.tier, 'standard', 'SocialRuntime 分部类超 40 行变更必须升入 L2 standard')

  const nonRuntimePlan = classifyChanges({
    ...baseCommon,
    changedFiles: [
      { path: 'src/DataTool/Program.cs', added: 90, deleted: 60 },
      { path: 'src/LoadTests/MixedWorkloadScenario.cs', added: 110, deleted: 50 },
    ],
  })
  assert.equal(nonRuntimePlan.tier, 'fast', '仅修改 DataTool/LoadTests 不影响线上容器运行时，热更卷就绪时应维持 L0 fast')
  assert.equal(nonRuntimePlan.needOdin, false)
  assert.equal(nonRuntimePlan.needBackup, false)
})

test('GA-FIX-20261213-32: git diff 输出无尾斜杠 vendor/YuoCore 子模块指针变更时，未显式传 yuoChanged 亦必须直判 L3 full 且重编 odin', () => {
  const yuoSubmodulePlan = classifyChanges({
    ...baseCommon,
    hotMountReady: true,
    changedFiles: [{ path: 'vendor/YuoCore', added: 1, deleted: 1 }],
  })
  assert.equal(yuoSubmodulePlan.tier, 'full', 'YuoCore 子模块指针升级必须直判 L3 full，严禁误落 L0 fast 纯前端热更')
  assert.equal(yuoSubmodulePlan.needOdin, true, 'YuoCore 变更属于 ComputeNode 闭包，必须触发 odin 重编')
  assert.equal(yuoSubmodulePlan.stats.infraFileCount, 1)

  const slnPlan = classifyChanges({
    ...baseCommon,
    hotMountReady: true,
    changedFiles: [{ path: 'Game.slnx', added: 2, deleted: 0 }],
  })
  assert.equal(slnPlan.tier, 'full')
})

test('GA-FIX-20261213-60: 存在本地私有仓但远端缺可达 basePrivateRev 时禁止误落 L0 fast，显式 --mode fast 触发护栏拦截', () => {
  const unknownPrivPlan = classifyChanges({
    ...baseCommon,
    hotMountReady: true,
    privateBaseUnknown: true,
    changedFiles: [{ path: 'docs/frontend/cdn-assets.md', added: 30, deleted: 0 }],
  })
  assert.equal(unknownPrivPlan.tier, 'quick', '缺少远端私有仓基线时严禁走 L0 fast 漏编私有服务端')
  assert.equal(unknownPrivPlan.deployStrategy, 'container')
  assert.equal(unknownPrivPlan.verifyCmd, 'bash scripts/verify.sh --quick')

  assert.throws(
    () =>
      classifyChanges({
        ...baseCommon,
        hotMountReady: true,
        privateBaseUnknown: true,
        requestedMode: 'fast',
        changedFiles: [{ path: 'frontend/src/game/cdnAssets.ts', added: 5, deleted: 2 }],
      }),
    /安全护栏拦截/
  )

  const knownPrivFrontendPlan = classifyChanges({
    ...baseCommon,
    hotMountReady: true,
    privateBaseUnknown: false,
    changedFiles: [],
    privateChangedFiles: [{ path: 'frontend/cdn/manifest.json', added: 12, deleted: 4 }],
  })
  assert.equal(knownPrivFrontendPlan.tier, 'fast', '私有仓基线可达且仅改私有前端 CDN 清单时允许走 L0 fast')
  assert.equal(knownPrivFrontendPlan.deployStrategy, 'web-hot')
})
