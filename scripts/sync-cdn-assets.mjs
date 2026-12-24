#!/usr/bin/env node
/**
 * 游戏静态图片资源 HD CDN 增量同步脚本（蜜蜂图床 v2，独立 200 MB 配额上限）
 *
 * 职责与开源隔离约束：
 * 1. 优先采集 HD 高清优化版图片（art/avatars、art/items、art/legacy_128、art/buildings、art/scenes、art/mascot）
 *    并结合 Web 兜底资源与内置动态表情（frontend/public/emotes/*.gif），按稳定资源键生成增量清单；
 * 2. 严格执行 200 MB（默认 209,715,200 字节）配额硬上限，绝不侵占传音 200 MB 与 150 MB 备用配额；
 * 3. 输出精简的 `manifest.json`（仅含 key -> URL）与本地锁文件 `manifest.lock.json` 到私有目录
 *    （默认写入兄弟私有仓库 `../DaoHua-Private/frontend/cdn/`，若缺失则写入被 .gitignore 忽略的
 *    `frontend/src/private-cdn/`），绝不写入开源主仓库 Git 跟踪路径，杜绝第三方开源部署蹭用官方 CDN。
 *
 * 用法：
 *   BEEIMG_API_TOKEN='...' node scripts/sync-cdn-assets.mjs [--dry-run] [--prune]
 *     [--out <dir>] [--album-id <id>] [--album-name daohua-cdn] [--storage-id 18]
 *     [--max-bytes 209715200] [--concurrency 2] [--delay-ms 150] [--allow-no-album]
 */

import { manifestEntries, packItemPages } from './cdn-item-atlas.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const rootDir = path.resolve(__dirname, '..')

const DEFAULT_MAX_CDN_BYTES = 200 * 1024 * 1024 // 200 MB 硬上限
const IMAGE_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif'])

/** 从本地被 .gitignore 忽略的 .env 文件读取未在 process.env 设置的默认值（绝不覆盖显式环境变量）。 */
function loadLocalEnvDefaults() {
  const candidates = [
    path.join(rootDir, '.env.beeimg.local'),
    path.join(rootDir, '.env.release.local'),
  ]
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue
    try {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/)
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        if (eq <= 0) continue
        const key = line.slice(0, eq).trim()
        if (!key || process.env[key]) continue
        let value = line.slice(eq + 1).trim()
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1)
        }
        process.env[key] = value
      }
    } catch {
      // 局部环境文件读取失败时安全忽略
    }
  }
}

loadLocalEnvDefaults()

const DEFAULT_API_BASE = (process.env.BEEIMG_API_BASE_URL || 'https://www.beeimg.cn/api/v2').replace(/\/+$/, '')

function parseArgs(argv) {
  const args = {
    dryRun: false,
    checkOnly: false,
    prune: false,
    allowNoAlbum: false,
    token: process.env.BEEIMG_API_TOKEN || '',
    apiBase: DEFAULT_API_BASE,
    storageId: Number(process.env.BEEIMG_STORAGE_ID || 0) || 0,
    albumId: Number(process.env.BEEIMG_CDN_ALBUM_ID || 0) || 0,
    albumName: process.env.BEEIMG_CDN_ALBUM_NAME || 'daohua-cdn',
    maxBytes: Number(process.env.BEEIMG_CDN_QUOTA_BYTES || DEFAULT_MAX_CDN_BYTES) || DEFAULT_MAX_CDN_BYTES,
    concurrency: 2,
    delayMs: 150,
    outDir: '',
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--check') args.checkOnly = true
    else if (a === '--prune') args.prune = true
    else if (a === '--allow-no-album') args.allowNoAlbum = true
    else if (a === '--token') args.token = argv[++i] || ''
    else if (a === '--api-base') args.apiBase = (argv[++i] || DEFAULT_API_BASE).replace(/\/+$/, '')
    else if (a === '--storage-id') args.storageId = Number(argv[++i] || 0) || 0
    else if (a === '--album-id') args.albumId = Number(argv[++i] || 0) || 0
    else if (a === '--album-name') args.albumName = argv[++i] || 'daohua-cdn'
    else if (a === '--max-bytes') args.maxBytes = Number(argv[++i] || DEFAULT_MAX_CDN_BYTES) || DEFAULT_MAX_CDN_BYTES
    else if (a === '--concurrency') args.concurrency = Math.max(1, Math.min(4, Number(argv[++i] || 2) || 2))
    else if (a === '--delay-ms') args.delayMs = Math.max(0, Number(argv[++i] || 150) || 150)
    else if (a === '--out') args.outDir = argv[++i] || ''
    else if (a === '-h' || a === '--help') {
      console.log('用法: node scripts/sync-cdn-assets.mjs [--dry-run] [--check] [--prune] [--out <dir>] [--album-id <id>] [--album-name daohua-cdn] [--storage-id 18] [--max-bytes 209715200] [--allow-no-album]')
      process.exit(0)
    } else {
      console.error(`[sync-cdn-assets] 未知参数: ${a}`)
      process.exit(2)
    }
  }

  if (!args.outDir) {
    const privateRepo = path.resolve(rootDir, '..', 'DaoHua-Private')
    args.outDir = fs.existsSync(privateRepo)
      ? path.join(privateRepo, 'frontend', 'cdn')
      : path.join(rootDir, 'frontend', 'src', 'private-cdn')
  } else {
    args.outDir = path.resolve(args.outDir)
  }

  return args
}

function stripExt(fileName) {
  return fileName.replace(/\.(webp|png|jpe?g|gif)$/i, '')
}

function extRank(ext) {
  if (ext === '.webp') return 4
  if (ext === '.gif') return 3
  if (ext === '.png') return 2
  return 1
}

function listImages(dir, allowedExts = IMAGE_EXTS) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && allowedExts.has(path.extname(e.name).toLowerCase()))
    .map(e => e.name)
}

/** 按 HD 优先层级收集单类别资产，按 key 去重保留最优 WebP/GIF 母模。 */
function collectCategory(prefix, buckets, keyTransform = stripExt) {
  const best = new Map()
  for (const { dir, tier, exts } of buckets) {
    for (const file of listImages(dir, exts ?? IMAGE_EXTS)) {
      const id = keyTransform(file)
      if (!id) continue
      const key = `${prefix}:${id}`
      const ext = path.extname(file).toLowerCase()
      const abs = path.join(dir, file)
      const rank = extRank(ext)
      const prev = best.get(key)
      if (!prev || tier > prev.tier || (tier === prev.tier && rank > prev.rank)) {
        best.set(key, { key, abs, ext, tier, rank, category: prefix })
      }
    }
  }
  return Array.from(best.values())
}

/** 扫描全仓库可上 CDN 的游戏图片资产（HD 优先，供 CDN 正常时自动采用高清资源）。 */
function scanLocalCdnAssets() {
  const assets = [
    ...collectCategory('avatar', [
      { dir: path.join(rootDir, 'art', 'avatars'), tier: 3, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'frontend', 'public', 'avatars'), tier: 1, exts: new Set(['.webp']) },
    ]),
    ...collectCategory('item', [
      { dir: path.join(rootDir, 'art', 'items'), tier: 3, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'art', 'legacy_128'), tier: 2, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'frontend', 'src', 'assets', 'items'), tier: 1, exts: new Set(['.webp']) },
    ]),
    ...collectCategory('building', [
      { dir: path.join(rootDir, 'art', 'buildings'), tier: 3, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'frontend', 'src', 'assets', 'buildings'), tier: 1, exts: new Set(['.webp']) },
    ]),
    ...collectCategory('scene', [
      { dir: path.join(rootDir, 'art', 'scenes'), tier: 3, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'frontend', 'src', 'assets', 'scenes'), tier: 1, exts: new Set(['.webp']) },
    ]),
    ...collectCategory('mascot', [
      { dir: path.join(rootDir, 'art', 'mascot'), tier: 3, exts: new Set(['.webp']) },
      { dir: path.join(rootDir, 'frontend', 'public', 'mascot'), tier: 1, exts: new Set(['.webp']) },
    ]),
    ...collectCategory(
      'emote',
      [{ dir: path.join(rootDir, 'frontend', 'public', 'emotes'), tier: 2, exts: new Set(['.gif']) }],
      file => {
        const m = file.match(/^s(\d+)\.gif$/i)
        return m ? m[1] : ''
      },
    ),
  ]

  assets.sort((a, b) => a.key.localeCompare(b.key))
  return assets.map(item => {
    const buf = fs.readFileSync(item.abs)
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
    return {
      ...item,
      sizeBytes: buf.byteLength,
      sha256,
      sourceRel: path.relative(rootDir, item.abs).replace(/\\/g, '/'),
    }
  })
}

function mimeFromExt(ext) {
  switch (ext) {
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.png': return 'image/png'
    default: return 'image/jpeg'
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function apiJson(apiBase, token, method, relPath, body) {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  }
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(`${apiBase}${relPath}`, init)
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* 文本响应容错 */ }
  return { status: res.status, ok: res.ok, text, json }
}

async function resolveStorageId(args) {
  if (args.storageId > 0) return args.storageId
  const res = await apiJson(args.apiBase, args.token, 'GET', '/group')
  if (!res.ok || res.json?.status !== 'success') {
    throw new Error(`探测储存驱动失败 (HTTP ${res.status}): ${res.text.slice(0, 200)}`)
  }
  const id = Number(res.json?.data?.storages?.[0]?.id || 0)
  if (!id) throw new Error('当前账号角色组未返回可用的 storage_id')
  return id
}

async function resolveAlbumId(args) {
  if (args.albumId > 0) return args.albumId
  const list = await apiJson(args.apiBase, args.token, 'GET', `/user/albums?q=${encodeURIComponent(args.albumName)}`)
  if (list.status === 401 || list.status === 403) {
    if (args.allowNoAlbum) {
      console.warn('[sync-cdn-assets] 警告: Token 缺少 user:album:read/write 权限，已按 --allow-no-album 上传至默认根相册。')
      return null
    }
    throw new Error('Token 缺少 user:album:read/write 权限（403），无法隔离创建 daohua-cdn 相册；请补充权限、传 --album-id 或显式加 --allow-no-album。')
  }
  const rows = list.json?.data?.data
  if (Array.isArray(rows)) {
    const found = rows.find(a => String(a?.name || '').trim().toLowerCase() === args.albumName.toLowerCase())
    if (found?.id) return Number(found.id)
  }
  const created = await apiJson(args.apiBase, args.token, 'POST', '/user/albums', {
    name: args.albumName,
    intro: '道化太初游戏 HD 静态资源 CDN（独立 200 MB 配额）',
  })
  if (!created.ok || !created.json?.data?.id) {
    throw new Error(`创建相册 ${args.albumName} 失败 (HTTP ${created.status}): ${created.text.slice(0, 200)}`)
  }
  console.log(`[sync-cdn-assets] 已创建专用相册 ${args.albumName} (album_id=${created.json.data.id})`)
  return Number(created.json.data.id)
}

async function uploadSingleAsset(args, storageId, albumId, item) {
  const bytes = item.bytes ?? fs.readFileSync(item.abs)
  const safeName = `${item.key.replace(/[^a-zA-Z0-9._-]/g, '_')}${item.slots ? '-' + item.sha256.slice(0, 16) : ''}${item.ext}`
  const maxAttempts = 4

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mimeFromExt(item.ext) }), safeName)
    form.append('storage_id', String(storageId))
    form.append('is_public', '0')
    if (albumId) form.append('album_id', String(albumId))

    try {
      const res = await fetch(`${args.apiBase}/upload`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${args.token}`,
        },
        body: form,
      })
      const text = await res.text()
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await sleep(400 * attempt * attempt)
          continue
        }
        throw new Error(`上传 ${item.key} 失败 (HTTP ${res.status}): ${text.slice(0, 200)}`)
      }
      const json = JSON.parse(text)
      if (json.status !== 'success' || !json.data?.public_url || !json.data?.id) {
        const msg = String(json.message || text.slice(0, 200))
        // WebDAV 储存驱动并发创建当日目录（MKCOL）或瞬时抖动可能返 405/5xx，自动退避重试
        if ((msg.includes('405') || msg.includes('429') || msg.includes('502') || msg.includes('503') || msg.includes('timeout')) && attempt < maxAttempts) {
          await sleep(400 * attempt * attempt)
          continue
        }
        throw new Error(`上传 ${item.key} 被拒绝: ${msg}`)
      }
      return {
        photoId: Number(json.data.id),
        url: String(json.data.public_url).trim(),
      }
    } catch (err) {
      if (attempt < maxAttempts && !(err instanceof Error && err.message.startsWith('上传 '))) {
        await sleep(400 * attempt * attempt)
        continue
      }
      throw err
    }
  }
  throw new Error(`上传 ${item.key} 重试耗尽`)
}

async function deletePhotos(args, photoIds) {
  if (photoIds.length === 0) return
  for (let i = 0; i < photoIds.length; i += 50) {
    const batch = photoIds.slice(i, i + 50)
    const res = await apiJson(args.apiBase, args.token, 'DELETE', '/user/photos', batch)
    if (!res.ok) {
      throw new Error(`清理旧图失败 (HTTP ${res.status}): ${res.text.slice(0, 200)}（请确认 Token 已开启 user:photo:write）`)
    }
  }
}

function readLockFile(lockPath) {
  if (!fs.existsSync(lockPath)) return { assets: {} }
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    return parsed && typeof parsed.assets === 'object' ? parsed : { assets: {} }
  } catch {
    return { assets: {} }
  }
}

function writeManifestOutputs(outDir, lockState) {
  fs.mkdirSync(outDir, { recursive: true })
  const entries = manifestEntries(lockState.assets)
  const sortedKeys = Object.keys(lockState.assets).sort()
  let totalBytes = 0
  for (const key of sortedKeys) {
    const entry = lockState.assets[key]
    totalBytes += Number(entry?.sizeBytes || 0)
  }

  const nowIso = new Date().toISOString()
  const manifest = {
    version: 1,
    generatedAt: nowIso,
    entries,
  }
  const nextLock = {
    ...lockState,
    updatedAt: nowIso,
    totalBytes,
    assetCount: sortedKeys.length,
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(outDir, 'manifest.lock.json'), `${JSON.stringify(nextLock, null, 2)}\n`, 'utf8')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const lockPath = path.join(args.outDir, 'manifest.lock.json')
  const lockState = readLockFile(lockPath)
  const names = listImages(path.join(rootDir, 'frontend/src/assets/items'), new Set(['.webp'])).map(stripExt)
  const localAssets = packItemPages(scanLocalCdnAssets(), lockState.assets, new Set(names))
  const totalBytes = localAssets.reduce((sum, item) => sum + item.sizeBytes, 0)

  const byCategory = new Map()
  for (const item of localAssets) {
    const stat = byCategory.get(item.category) ?? { count: 0, bytes: 0 }
    stat.count += 1
    stat.bytes += item.sizeBytes
    byCategory.set(item.category, stat)
  }

  console.log(`[sync-cdn-assets] 扫描本地 HD 游戏资源完成：共 ${localAssets.length} 项，总计 ${(totalBytes / 1024 / 1024).toFixed(2)} MB / 上限 ${(args.maxBytes / 1024 / 1024).toFixed(0)} MB`)
  for (const [cat, stat] of byCategory.entries()) {
    console.log(`  - ${cat.padEnd(10)} ${String(stat.count).padStart(4)} 项  ${(stat.bytes / 1024 / 1024).toFixed(2)} MB`)
  }
  console.log(`[sync-cdn-assets] 私有清单输出目录: ${args.outDir}`)

  if (totalBytes > args.maxBytes) {
    console.error(`[sync-cdn-assets] 错误: 本地待同步资源总计 ${(totalBytes / 1024 / 1024).toFixed(2)} MB，超过 200 MB 配额硬上限，已中止！`)
    process.exit(1)
  }

  const localMap = new Map(localAssets.map(a => [a.key, a]))

  const toUpload = []
  const replacedOldPhotoIds = []
  let metadataChanged = false
  for (const item of localAssets) {
    const prev = lockState.assets[item.key]
    if (prev && prev.sha256 === item.sha256 && prev.url) {
      // 同像素改名或源文件元数据变化只刷新槽位清单，不重复上传相同页。
      if (item.slots && item.sourceHash !== prev.sourceHash) {
        prev.slots = item.slots
        prev.sourceHash = item.sourceHash
        metadataChanged = true
      }
      continue
    }
    toUpload.push(item)
    if (prev?.photoId) replacedOldPhotoIds.push(Number(prev.photoId))
  }

  const obsoleteKeys = Object.keys(lockState.assets).filter(k => !localMap.has(k))
  const obsoletePhotoIds = obsoleteKeys.map(k => Number(lockState.assets[k]?.photoId || 0)).filter(id => id > 0)

  console.log(`[sync-cdn-assets] 增量计划：复用 ${localAssets.length - toUpload.length} 项，待上传 ${toUpload.length} 项，陈旧项 ${obsoleteKeys.length} 项`)

  if (args.checkOnly) {
    if (metadataChanged || toUpload.length > 0 || obsoleteKeys.length > 0) {
      console.error(`[sync-cdn-assets] 检测到未同步的 CDN 资源变更（待上传 ${toUpload.length} 项，陈旧 ${obsoleteKeys.length} 项）；请运行 node scripts/sync-cdn-assets.mjs --prune 同步后再发布。`)
      process.exit(1)
    }
    console.log('[sync-cdn-assets] --check 通过：本地全部 HD 游戏资源均已与私有 CDN 清单对齐。')
    return
  }

  if (args.dryRun) {
    console.log('[sync-cdn-assets] --dry-run 完成，未发起网络请求。')
    return
  }

  if (toUpload.length === 0 && obsoleteKeys.length === 0) {
    if (metadataChanged || !fs.existsSync(path.join(args.outDir, 'manifest.json'))) writeManifestOutputs(args.outDir, lockState)
    console.log(`[sync-cdn-assets] 全部 ${localAssets.length} 项资源已是最新，跳过网络请求。`)
    return
  }

  if (!args.token) {
    console.error('[sync-cdn-assets] 错误: 缺少蜜蜂图床 API 令牌，请设置环境变量 BEEIMG_API_TOKEN 或传 --token。')
    process.exit(2)
  }

  const storageId = await resolveStorageId(args)
  const albumId = await resolveAlbumId(args)
  lockState.storageId = storageId
  lockState.albumId = albumId
  lockState.albumName = args.albumName

  let completed = 0
  let cursor = 0

  // 首张串行预热：避免 WebDAV 驱动在当日目录首次创建时因并发 MKCOL 触发 405
  if (toUpload.length > 0) {
    const firstItem = toUpload[cursor++]
    const firstUploaded = await uploadSingleAsset(args, storageId, albumId, firstItem)
    lockState.assets[firstItem.key] = {
      sha256: firstItem.sha256,
      photoId: firstUploaded.photoId,
      url: firstUploaded.url,
      sizeBytes: firstItem.sizeBytes,
      sourceRel: firstItem.sourceRel,
      slots: firstItem.slots,
      sourceHash: firstItem.sourceHash,
    }
    completed++
    writeManifestOutputs(args.outDir, lockState)
  }

  async function worker() {
    while (cursor < toUpload.length) {
      const idx = cursor++
      const item = toUpload[idx]
      const uploaded = await uploadSingleAsset(args, storageId, albumId, item)
      lockState.assets[item.key] = {
        sha256: item.sha256,
        photoId: uploaded.photoId,
        url: uploaded.url,
        sizeBytes: item.sizeBytes,
        sourceRel: item.sourceRel,
        slots: item.slots,
        sourceHash: item.sourceHash,
      }
      completed++
      if (completed % 25 === 0 || completed === toUpload.length) {
        writeManifestOutputs(args.outDir, lockState)
        console.log(`[sync-cdn-assets] 进度 ${completed}/${toUpload.length}（已断点落盘）`)
      }
      if (args.delayMs > 0 && cursor < toUpload.length) {
        await sleep(args.delayMs)
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(args.concurrency, Math.max(1, toUpload.length - cursor)) }, () => worker()))
  } catch (err) {
    writeManifestOutputs(args.outDir, lockState)
    throw err
  }

  if (args.prune) {
    const pruneIds = Array.from(new Set([...replacedOldPhotoIds, ...obsoletePhotoIds])).filter(id => id > 0)
    if (pruneIds.length > 0) {
      await deletePhotos(args, pruneIds)
      console.log(`[sync-cdn-assets] 已清理 ${pruneIds.length} 张陈旧 CDN 图片。`)
    }
    for (const k of obsoleteKeys) delete lockState.assets[k]
  } else if (obsoleteKeys.length > 0) {
    for (const k of obsoleteKeys) delete lockState.assets[k]
  }

  writeManifestOutputs(args.outDir, lockState)
  console.log(`[sync-cdn-assets] 同步完成！已写入 ${path.join(args.outDir, 'manifest.json')}（共 ${Object.keys(lockState.assets).length} 项）`)
}

main().catch(err => {
  console.error(`[sync-cdn-assets] 失败: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
