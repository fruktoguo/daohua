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
