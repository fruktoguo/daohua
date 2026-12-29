#!/usr/bin/env node
/**
 * 生产发布变更范围与复杂度自适应分类器。
 *
 * 对比线上当前运行的容器 revision（含可选私有仓/YuoCore revision、远端库/存档 schema 版本、
 * 宿主机静态热更卷挂载状态）与目标提交 HEAD，确定性裁决四档发布模式（fast / quick / standard / full）
 * 及正交子任务开关（NEED_ODIN / NEED_HD_PACK / NEED_CADDY / NEED_BACKUP / SMOKE_LEVEL）。
 *
 * 用法：
 *   node scripts/classify-release-scope.mjs [选项]
 *
 * 选项：
 *   --base <rev>               远端 daohua-app 当前运行的主仓 Git commit
 *   --head <rev>               本地目标发布 commit（默认 HEAD）
 *   --base-private <rev>       远端当前运行的私有仓 commit（可选）
 *   --head-private <rev>       本地私有仓目标 commit（默认自动读取 ../DaoHua-Private HEAD）
 *   --base-yuo <rev>           远端当前运行的 YuoCore commit（可选）
 *   --remote-db-schema <int>   远端 platform.schema_version 当前最大值（可选）
 *   --remote-section-min <int> 远端 player_state_heads 最小 schema_version（可选，0 表示空库）
 *   --remote-section-max <int> 远端 player_state_heads 最大 schema_version（可选，0 表示空库）
 *   --hot-mount-ready <0|1>    远端 daohua-app 是否已挂载 /app/host-static（默认 0）
 *   --mode <mode>              auto（默认）| fast | quick | standard | full
 *   --format <fmt>             human（默认）| json | shell
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT_DIR = path.resolve(__dirname, '..')

/** 高风险核心结算/持久化/账本源码匹配规则（触及且超过阈值行数时自动升入 L2 跑单测）。 */
const CORE_RISK_CS_RE = /(?:^|\/)(MarketRuntime|MarketBailoutService|Postgres.*Repository|SectionCodec|DeterministicCombatEngine|DeterministicBatchEngine|DuelScriptEngine|SimulationEngine|EcsGameRuntime|EcsWorldShard|EcsActionPipeline|EcsPlayerRuntimeAdapter|ActionExecutionRules|ActionAdmissionSystem|ActionParticipationSessionEngine|CombatActSystem|CombatActionRules|SimultaneousCombatWave|LoadoutCommand|SocialRuntime|ComputeResultCommitter|SessionAuthentication)(?:\.[^/]+)?\.cs$/i

/** 不进入生产宿主与计算节点运行时的开发/压测命令行项目路径。 */
function isNonRuntimeSrcPath(filePath) {
  return filePath.startsWith('src/DataTool/') || filePath.startsWith('src/LoadTests/')
}

/** 触发 L3 全量安全门禁的基础设施与持久化红线路径。 */
function isInfraOrSchemaPath(filePath) {
  return (
    filePath === 'src/Server/Clean/PostgresSchema.cs' ||
    filePath === 'src/Domain/Persistence/SectionCodec.cs' ||
    filePath === 'Dockerfile' ||
    filePath === '.dockerignore' ||
    filePath === 'scripts/docker-build-prod.sh' ||
    filePath === 'scripts/release-prod.sh' ||
    filePath === 'Directory.Build.props' ||
    filePath === 'global.json' ||
    filePath === 'Game.slnx' ||
    filePath === 'nuget.config' ||
    filePath.startsWith('migrations/') ||
    filePath.startsWith('deploy/') ||
    filePath === 'vendor/YuoCore' ||
    filePath.startsWith('vendor/YuoCore/')
  )
}

/** 触发 HD 画质包重新生成与上传的资源路径。 */
function isHdPackInputPath(filePath) {
  return (
    filePath.startsWith('art/') ||
    filePath.startsWith('frontend/src/assets/items/') ||
    filePath.startsWith('frontend/src/assets/buildings/') ||
    filePath === 'scripts/gen-hd-pack.mjs' ||
    filePath === 'scripts/gen-asset-manifest.mjs'
  )
}

/** 触发远端 Caddy 配置安装与重载的路径。 */
function isCaddyInputPath(filePath) {
  return filePath.startsWith('deploy/') || filePath === 'frontend/public/privacy.html'
}

/** 触发 odin 计算节点重新交叉编译与切换的闭包路径（ComputeNode -> Domain + Ecs + YuoCore + 内嵌配表）。 */
function isOdinClosurePath(filePath) {
  return (
    filePath.startsWith('config/game-data/') ||
    filePath.startsWith('src/Domain/') ||
    filePath.startsWith('src/Ecs/') ||
    filePath.startsWith('src/ComputeNode/') ||
    filePath === 'vendor/YuoCore' ||
    filePath.startsWith('vendor/YuoCore/') ||
    filePath === 'Directory.Build.props' ||
    filePath === 'global.json'
  )
}

/** 影响前端构建产物或词条/模拟器生成的路径。 */
function isFrontendImpactPath(filePath) {
  return (
    filePath.startsWith('frontend/') ||
    filePath.startsWith('src/Protocol/') ||
    filePath.startsWith('config/game-data/') ||
    filePath.startsWith('docs/design/战斗演武画廊/v2/') ||
    filePath.startsWith('docs/design/战斗演武画廊/vfx/') ||
    filePath === 'scripts/gen-simulator-catalog.mjs' ||
    filePath === 'scripts/export-i18n-csv.mjs' ||
    filePath === 'scripts/gen-asset-manifest.mjs'
  )
}

/** 影响服务端容器二进制运行时的主仓路径（决定能否走纯静态前端热更）。 */
function isBackendRuntimePath(filePath) {
  if (isNonRuntimeSrcPath(filePath)) return false
  return (
    filePath.startsWith('src/') ||
    filePath.startsWith('config/game-data/') ||
    isInfraOrSchemaPath(filePath)
  )
}

/**
 * 归一化用户请求的模式名称。
 * @param {string | undefined} raw 原始模式参数
 * @returns {'auto' | 'fast' | 'quick' | 'standard' | 'full'}
 */
export function normalizeMode(raw) {
  const mode = String(raw || 'auto').trim().toLowerCase()
  if (mode === '' || mode === 'auto') return 'auto'
  if (mode === 'fast' || mode === 'fast-web' || mode === 'web-hot' || mode === 'l0') return 'fast'
  if (mode === 'quick' || mode === 'l1') return 'quick'
  if (mode === 'standard' || mode === 'normal' || mode === 'l2') return 'standard'
  if (mode === 'full' || mode === 'l3') return 'full'
  throw new Error(`不支持的发布模式: ${raw}（可选 auto | fast | quick | standard | full）`)
}

/**
 * 从配表统一 diff 文本中提取「净删除」的顶层/条目资产 ID（排除仅移动位置或缩进重排的同名 ID）。
 * @param {string} diffText git diff 文本
 * @returns {string[]}
 */
export function extractRemovedCatalogIds(diffText) {
  if (!diffText) return []
  const removed = new Set()
  const added = new Set()
  const lineRe = /^([+-])\s*"id"\s*:\s*"([^"]+)"/gm
  let match
  while ((match = lineRe.exec(diffText)) !== null) {
    const sign = match[1]
    const id = match[2]
    if (sign === '-') removed.add(id)
    else if (sign === '+') added.add(id)
  }
  return [...removed].filter(id => !added.has(id)).sort()
}

/**
 * 纯函数：根据已采集的仓库与远端对比事实，裁决最终发布档位与执行开关。
 * @param {object} input 判定输入载荷
 */
export function classifyChanges(input) {
  const requestedMode = normalizeMode(input.requestedMode)
  const hasValidBase = Boolean(input.baseRev && input.baseCommitReachable !== false)
  const changedFiles = input.changedFiles || []
  const privateChangedFiles = input.privateChangedFiles || []
  const privateBaseUnknown = Boolean(input.privateBaseUnknown)
  const removedCatalogIds = input.removedCatalogIds || []
  const yuoChanged = Boolean(input.yuoChanged)
  const hotMountReady = Boolean(input.hotMountReady)

  const targetDbSchema = Number.isInteger(input.targetDbSchema) ? input.targetDbSchema : null
  const targetSectionSchema = Number.isInteger(input.targetSectionSchema) ? input.targetSectionSchema : null
  const remoteDbSchema = Number.isInteger(input.remoteDbSchema) ? input.remoteDbSchema : null
  const remoteSectionMin = Number.isInteger(input.remoteSectionMin) ? input.remoteSectionMin : null
  const remoteSectionMax = Number.isInteger(input.remoteSectionMax) ? input.remoteSectionMax : null

  const dbSchemaDrift =
    targetDbSchema !== null && remoteDbSchema !== null && remoteDbSchema !== targetDbSchema
  const sectionSchemaDrift =
    targetSectionSchema !== null &&
    remoteSectionMax !== null &&
    remoteSectionMax > 0 &&
    (remoteSectionMin !== targetSectionSchema || remoteSectionMax !== targetSectionSchema)
  const schemaDrift = dbSchemaDrift || sectionSchemaDrift

  const infraFiles = []
  const catalogFiles = []
  const backendRuntimeFiles = []
  const coreRiskCsFiles = []
  let backendCsFileCount = 0
  let backendCsChurn = 0
  let needHdPack = false
  let needCaddy = false
  let needOdin = yuoChanged
  let hasFrontendImpact = false

  for (const item of changedFiles) {
    const p = item.path.replace(/\\/g, '/')
    const churn = (item.added || 0) + (item.deleted || 0)
    if (isInfraOrSchemaPath(p)) infraFiles.push(p)
    if (p.startsWith('config/game-data/')) catalogFiles.push(p)
    if (isBackendRuntimePath(p)) backendRuntimeFiles.push(p)
    if (isHdPackInputPath(p)) needHdPack = true
    if (isCaddyInputPath(p)) needCaddy = true
    if (isOdinClosurePath(p)) needOdin = true
    if (isFrontendImpactPath(p)) hasFrontendImpact = true

    if (p.startsWith('src/') && !isNonRuntimeSrcPath(p) && p.endsWith('.cs')) {
      backendCsFileCount++
      backendCsChurn += churn
      if (CORE_RISK_CS_RE.test(p)) coreRiskCsFiles.push(p)
    }
  }

  let privateServerChanged = false
  let privateFrontendChanged = false
  for (const item of privateChangedFiles) {
    const p = item.path.replace(/\\/g, '/')
    const churn = (item.added || 0) + (item.deleted || 0)
    if (p.startsWith('server/')) {
      privateServerChanged = true
      backendRuntimeFiles.push(`private:${p}`)
      if (p.endsWith('.cs')) {
        backendCsFileCount++
        backendCsChurn += churn
      }
    }
    if (p.startsWith('frontend/')) {
      privateFrontendChanged = true
      hasFrontendImpact = true
    }
  }

  if (yuoChanged) {
    if (!infraFiles.includes('vendor/YuoCore')) infraFiles.push('vendor/YuoCore')
    if (!backendRuntimeFiles.includes('vendor/YuoCore')) backendRuntimeFiles.push('vendor/YuoCore')
  }

  const hasBackendImpact = backendRuntimeFiles.length > 0 || privateServerChanged || privateBaseUnknown || schemaDrift
  if (privateBaseUnknown) {
    hasFrontendImpact = true
  }
  const reasons = []
  let autoTier = 'quick'

  if (!hasValidBase) {
    autoTier = 'full'
    reasons.push('未获取到线上运行基线 commit（或本地缺失该提交），回退 L3 全量安全模式')
    needOdin = true
    needCaddy = true
    needHdPack = true
    hasFrontendImpact = true
  } else if (schemaDrift || infraFiles.length > 0) {
    autoTier = 'full'
    if (dbSchemaDrift) reasons.push(`数据库 Schema 待升级 (${remoteDbSchema} -> ${targetDbSchema})`)
    if (sectionSchemaDrift) reasons.push(`玩家存档分段版本待迁移 (${remoteSectionMin}..${remoteSectionMax} -> ${targetSectionSchema})`)
    if (infraFiles.length > 0) reasons.push(`触及持久化或基建红线文件 (${infraFiles.slice(0, 4).join(', ')}${infraFiles.length > 4 ? ' 等' : ''})`)
  } else if (!hasBackendImpact) {
    if (hotMountReady) {
      autoTier = 'fast'
      reasons.push(
        changedFiles.length === 0 && !privateFrontendChanged
          ? '主仓与后端运行时无新增变更，走 L0 静态热更快速对齐'
          : `仅涉及前端/静态/文档变更（共 ${changedFiles.length + privateChangedFiles.length} 个文件），远端热更挂载已就绪`
      )
    } else {
      autoTier = 'quick'
      reasons.push('仅涉及前端/静态变更，但远端 daohua-app 尚未挂载 /app/host-static，本次自动走 L1 容器快发以激活热更底座')
    }
  } else if (
    removedCatalogIds.length > 0 ||
    backendCsFileCount > 6 ||
    backendCsChurn > 120 ||
    (coreRiskCsFiles.length > 0 && backendCsChurn > 40)
  ) {
    autoTier = 'standard'
    if (removedCatalogIds.length > 0) {
      reasons.push(`配表存在已移除/重命名 ID (${removedCatalogIds.slice(0, 5).join(', ')}${removedCatalogIds.length > 5 ? ' 等' : ''})`)
    }
    if (backendCsFileCount > 6 || backendCsChurn > 120) {
      reasons.push(`后端 C# 改动规模较大 (${backendCsFileCount} 个文件, ${backendCsChurn} 行变更)`)
    } else if (coreRiskCsFiles.length > 0 && backendCsChurn > 40) {
      reasons.push(`触及核心引擎/仓储文件且变更 ${backendCsChurn} 行 (${coreRiskCsFiles.slice(0, 3).map(f => path.basename(f)).join(', ')})`)
    }
  } else {
    autoTier = 'quick'
    const parts = []
    if (catalogFiles.length > 0) parts.push(`配表增改 ${catalogFiles.length} 项（无删 ID）`)
    if (backendCsFileCount > 0) parts.push(`轻量 C# 改动 ${backendCsFileCount} 个文件/${backendCsChurn} 行`)
    if (privateBaseUnknown) parts.push('远端缺可达私有仓基线，走容器构建对齐私有模块')
    if (hasFrontendImpact) parts.push('含前端同步构建')
    reasons.push(`命中轻量变更快发条件（${parts.join('，') || '无高风险核心改动'}）`)
  }

  // 处理显式模式覆盖与安全硬护栏
  let finalTier = requestedMode === 'auto' ? autoTier : requestedMode
  if (requestedMode !== 'auto' && requestedMode !== autoTier) {
    if (requestedMode === 'fast') {
      if (hasBackendImpact || !hasValidBase) {
        throw new Error(
          `安全护栏拦截：当前变更包含后端/配表/持久化改动或缺少远端基线（自动判定为 ${autoTier}），禁止使用 --mode fast 仅热更静态前端！请改用 --mode quick 或 auto。`
        )
      }
      if (!hotMountReady) {
        throw new Error(
          '安全护栏拦截：远端 daohua-app 容器尚未挂载 /app/host-static 目录，首次升级请使用 --mode quick 或 auto 部署一次新容器后再使用 fast 热更。'
        )
      }
    }
    reasons.push(`人工显式指定 --mode ${requestedMode}（自动建议原为 ${autoTier}）`)
  }

  const mustProtectDbWithBackup =
    schemaDrift ||
    infraFiles.some(f =>
      f === 'src/Server/Clean/PostgresSchema.cs' ||
      f === 'src/Domain/Persistence/SectionCodec.cs' ||
      f.startsWith('migrations/')
    )

  let deployStrategy = 'container'
  let verifyCmd = 'bash scripts/verify.sh --full'
  let needBackup = true
  let dockerNoPull = false
  let smokeLevel = 'full'

  if (finalTier === 'fast') {
    deployStrategy = 'web-hot'
    verifyCmd = 'bash scripts/verify.sh --frontend --quick'
    needBackup = false
    dockerNoPull = true
    needOdin = false
    needCaddy = false
    smokeLevel = 'web-hot'
  } else if (finalTier === 'quick') {
    deployStrategy = 'container'
    if (hasBackendImpact && hasFrontendImpact) {
      verifyCmd = 'bash scripts/verify.sh --quick'
    } else if (hasBackendImpact) {
      verifyCmd = 'bash scripts/verify.sh --backend --quick'
    } else {
      verifyCmd = 'bash scripts/verify.sh --frontend --quick'
    }
    needBackup = mustProtectDbWithBackup
    dockerNoPull = true
    smokeLevel = mustProtectDbWithBackup ? 'public' : 'light'
  } else if (finalTier === 'standard') {
    deployStrategy = 'container'
    verifyCmd = 'bash scripts/verify.sh'
    needBackup = true
    dockerNoPull = true
    smokeLevel = 'public'
  } else {
    deployStrategy = 'container'
    verifyCmd = 'bash scripts/verify.sh --full'
    needBackup = true
    dockerNoPull = false
    smokeLevel = 'full'
  }

  const tierLabels = {
    fast: 'L0 · 纯前端零停机静态热更 (fast)',
    quick: 'L1 · 极速编译快发 (quick)',
    standard: 'L2 · 常规单测发布 (standard)',
    full: 'L3 · 全量安全发布 (full)',
  }

  return {
    requestedMode,
    autoTier,
    tier: finalTier,
    tierLabel: tierLabels[finalTier],
    deployStrategy,
    verifyCmd,
    needBackup,
    needOdin,
    needHdPack,
    needCaddy,
    dockerNoPull,
    smokeLevel,
    schemaDrift,
    removedCatalogIds,
    stats: {
      totalChangedFiles: changedFiles.length + privateChangedFiles.length,
      catalogFileCount: catalogFiles.length,
      backendCsFileCount,
      backendCsChurn,
      coreRiskCsCount: coreRiskCsFiles.length,
      infraFileCount: infraFiles.length,
    },
    reasons,
  }
}

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function tryRunGit(cwd, args) {
  try {
    return runGit(cwd, args)
  } catch {
    return null
  }
}

function parseNumstat(output) {
  if (!output) return []
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      const [addedRaw, deletedRaw, ...rest] = line.split('\t')
      // 处理重命名格式 dir/{old => new}/file.cs：取箭头后的新路径用于后缀与目录归类
      const rawPath = rest.join('\t').replace(/\{[^{}]* => ([^{}]*)\}/g, '$1').replace(/.* => /, '')
      const binary = addedRaw === '-' || deletedRaw === '-'
      return {
        path: rawPath,
        added: binary ? 0 : Number.parseInt(addedRaw, 10) || 0,
        deleted: binary ? 0 : Number.parseInt(deletedRaw, 10) || 0,
        binary,
      }
    })
}

function readSchemaConst(rev, relPath, constName) {
  const content = tryRunGit(ROOT_DIR, ['show', `${rev}:${relPath}`])
  if (!content) return null
  const re = new RegExp(`public const int ${constName}\\s*=\\s*(\\d+)`)
  const m = re.exec(content)
  return m ? Number.parseInt(m[1], 10) : null
}

function shellQuote(val) {
  const s = String(val ?? '')
  return `'${s.replace(/'/g, `'\\''`)}'`
}

function parseCliArgs(argv) {
  const opts = {
    baseRev: '',
    headRev: 'HEAD',
    basePrivateRev: '',
    headPrivateRev: '',
    baseYuoRev: '',
    remoteDbSchema: null,
    remoteSectionMin: null,
    remoteSectionMax: null,
    hotMountReady: false,
    requestedMode: 'auto',
    format: 'human',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} 缺少参数值`)
      return argv[++i]
    }
    switch (arg) {
      case '--base': opts.baseRev = next(); break
      case '--head': opts.headRev = next(); break
      case '--base-private': opts.basePrivateRev = next(); break
      case '--head-private': opts.headPrivateRev = next(); break
      case '--base-yuo': opts.baseYuoRev = next(); break
      case '--remote-db-schema': {
        const v = next()
        opts.remoteDbSchema = /^\d+$/.test(v) ? Number.parseInt(v, 10) : null
        break
      }
      case '--remote-section-min': {
        const v = next()
        opts.remoteSectionMin = /^\d+$/.test(v) ? Number.parseInt(v, 10) : null
        break
      }
      case '--remote-section-max': {
        const v = next()
        opts.remoteSectionMax = /^\d+$/.test(v) ? Number.parseInt(v, 10) : null
        break
      }
      case '--hot-mount-ready': opts.hotMountReady = next() === '1'; break
      case '--mode': opts.requestedMode = next(); break
      case '--format': opts.format = next(); break
      case '-h':
      case '--help':
        console.log(
          '用法: node scripts/classify-release-scope.mjs [--base <rev>] [--head <rev>] [--base-private <rev>] [--base-yuo <rev>] ' +
          '[--remote-db-schema <n>] [--remote-section-min <n>] [--remote-section-max <n>] [--hot-mount-ready 0|1] ' +
          '[--mode auto|fast|quick|standard|full] [--format human|json|shell]'
        )
        process.exit(0)
        break
      default:
        throw new Error(`未知参数: ${arg}`)
    }
  }
  return opts
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const resolvedHead = runGit(ROOT_DIR, ['rev-parse', '--verify', opts.headRev])
  const baseCommitReachable = Boolean(
    opts.baseRev && tryRunGit(ROOT_DIR, ['cat-file', '-e', `${opts.baseRev}^{commit}`]) !== null
  )

  let changedFiles = []
  let removedCatalogIds = []
  if (baseCommitReachable && opts.baseRev !== resolvedHead) {
    changedFiles = parseNumstat(runGit(ROOT_DIR, ['diff', '--numstat', `${opts.baseRev}..${resolvedHead}`]))
    const hasCatalogChange = changedFiles.some(f => f.path.startsWith('config/game-data/'))
    if (hasCatalogChange) {
      const catalogDiff = runGit(ROOT_DIR, ['diff', '-U0', `${opts.baseRev}..${resolvedHead}`, '--', 'config/game-data/'])
      removedCatalogIds = extractRemovedCatalogIds(catalogDiff)
    }
  }

  let yuoChanged = changedFiles.some(f => f.path.replace(/\\/g, '/') === 'vendor/YuoCore')
  if (opts.baseYuoRev) {
    const yuoTree = tryRunGit(ROOT_DIR, ['ls-tree', resolvedHead, '--', 'vendor/YuoCore']) || ''
    const m = /^160000\s+commit\s+([0-9a-f]{40,64})\t/.exec(yuoTree)
    if (m && m[1] !== opts.baseYuoRev) yuoChanged = true
  }

  let privateChangedFiles = []
  let privateBaseUnknown = false
  const privateRoot = path.resolve(ROOT_DIR, '..', 'DaoHua-Private')
  if (fs.existsSync(path.join(privateRoot, '.git'))) {
    const headPriv = opts.headPrivateRev || tryRunGit(privateRoot, ['rev-parse', '--verify', 'HEAD'])
    const privReachable = Boolean(
      opts.basePrivateRev &&
      headPriv &&
      tryRunGit(privateRoot, ['cat-file', '-e', `${opts.basePrivateRev}^{commit}`]) !== null
    )
    if (!privReachable) {
      privateBaseUnknown = true
    } else if (opts.basePrivateRev !== headPriv) {
      privateChangedFiles = parseNumstat(runGit(privateRoot, ['diff', '--numstat', `${opts.basePrivateRev}..${headPriv}`]))
    }
  }

  const targetDbSchema = readSchemaConst(resolvedHead, 'src/Server/Clean/PostgresSchema.cs', 'Version')
  const targetSectionSchema = readSchemaConst(resolvedHead, 'src/Domain/Persistence/SectionCodec.cs', 'CurrentSchemaVersion')

  const plan = classifyChanges({
    baseRev: opts.baseRev,
    baseCommitReachable,
    changedFiles,
    privateChangedFiles,
    privateBaseUnknown,
    removedCatalogIds,
    yuoChanged,
    hotMountReady: opts.hotMountReady,
    targetDbSchema,
    targetSectionSchema,
    remoteDbSchema: opts.remoteDbSchema,
    remoteSectionMin: opts.remoteSectionMin,
    remoteSectionMax: opts.remoteSectionMax,
    requestedMode: opts.requestedMode,
  })

  if (opts.format === 'json') {
    console.log(JSON.stringify(plan, null, 2))
    return
  }

  if (opts.format === 'shell') {
    const lines = [
      `PLAN_TIER=${shellQuote(plan.tier)}`,
      `PLAN_AUTO_TIER=${shellQuote(plan.autoTier)}`,
      `PLAN_TIER_LABEL=${shellQuote(plan.tierLabel)}`,
      `PLAN_DEPLOY_STRATEGY=${shellQuote(plan.deployStrategy)}`,
      `PLAN_VERIFY_CMD=${shellQuote(plan.verifyCmd)}`,
      `PLAN_NEED_BACKUP=${plan.needBackup ? '1' : '0'}`,
      `PLAN_NEED_ODIN=${plan.needOdin ? '1' : '0'}`,
      `PLAN_NEED_HD_PACK=${plan.needHdPack ? '1' : '0'}`,
      `PLAN_NEED_CADDY=${plan.needCaddy ? '1' : '0'}`,
      `PLAN_DOCKER_NO_PULL=${plan.dockerNoPull ? '1' : '0'}`,
      `PLAN_SMOKE_LEVEL=${shellQuote(plan.smokeLevel)}`,
      `PLAN_SCHEMA_DRIFT=${plan.schemaDrift ? '1' : '0'}`,
      `PLAN_REMOVED_CATALOG_IDS=${shellQuote(plan.removedCatalogIds.join(','))}`,
      `PLAN_REASON_SUMMARY=${shellQuote(plan.reasons.join('；'))}`,
    ]
    console.log(lines.join('\n'))
    return
  }

  console.log(`┌─ 自适应发布裁决: ${plan.tierLabel}`)
  console.log(`│  变更概况 : 共 ${plan.stats.totalChangedFiles} 个文件（后端 C# ${plan.stats.backendCsFileCount} 文件/${plan.stats.backendCsChurn} 行，配表 ${plan.stats.catalogFileCount} 项）`)
  console.log(`│  命中依据 : ${plan.reasons.join('；')}`)
  console.log(`│  本地门禁 : ${plan.verifyCmd}`)
  console.log(`│  部署通道 : ${plan.deployStrategy === 'web-hot' ? '宿主机静态零停机热更 (/opt/daohua/static/web)' : '不可变容器镜像受控发布'}`)
  console.log(
    `└─ 子项裁剪 : 备份=${plan.needBackup ? '执行' : '跳过'} | odin=${plan.needOdin ? '同步更新' : '跳过'} | HD包=${plan.needHdPack ? '同步更新' : '跳过'} | Caddy=${plan.needCaddy ? '重载' : '跳过'} | 烟测=${plan.smokeLevel}`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    main()
  } catch (err) {
    console.error(`错误: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
