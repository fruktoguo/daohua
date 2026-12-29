// ==============================================================================
// 文件名称: vite.config.ts
// 主要职责: 配置编辑器 Vite 架构与 Node.js 本地文件读写 / 领域校验 API 中间件
// ==============================================================================

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

const execAsync = promisify(exec);
const CURRENT_DIR = typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

const CONFIG_DIR = path.resolve(CURRENT_DIR, '../../config/game-data');
const BACKUP_DIR = path.resolve(CURRENT_DIR, '../../config/game-data/.backup');
const ALLOWED_ROOT_FILES = new Set(['manifest.json', 'expected-attributes.json', 'duel.json', 'market.json']);
const ALLOWED_CONFIG_SUBDIRS = new Set([
  'actions',
  'items',
  'abilities',
  'equipment',
  'monsters',
  'encounters',
  'maps',
  'buildings',
  'shop',
  'dungeons',
]);

export const MAX_CONFIG_BODY_BYTES = 16 * 1024 * 1024;

export class ApiValidationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isLoopbackHostName(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

export function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(hostHeader.trim());
}

export function isAllowedLocalUrlHeader(rawUrl: string | undefined, hostHeader: string | undefined): boolean {
  if (!rawUrl || rawUrl === 'null') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (!isLoopbackHostName(parsed.hostname)) return false;
    return parsed.host.toLowerCase() === (hostHeader ?? '').trim().toLowerCase();
  } catch {
    return false;
  }
}

export function validateConfigWriteSecurityHeaders(
  method: string | undefined,
  headers: Record<string, string | string[] | undefined>,
): { ok: true } | { ok: false; status: number; message: string } {
  const host = typeof headers.host === 'string' ? headers.host : undefined;
  if (!isAllowedHostHeader(host)) {
    return { ok: false, status: 403, message: 'Host 请求头不在 localhost/127.0.0.1 白名单内' };
  }
  const isWrite = method !== 'GET' && method !== 'HEAD';
  const rawFetchSite = Array.isArray(headers['sec-fetch-site']) ? headers['sec-fetch-site'][0] : headers['sec-fetch-site'];
  const fetchSite = String(rawFetchSite || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    return { ok: false, status: 403, message: '禁止跨站请求访问配表编辑器接口' };
  }
  if (isWrite && fetchSite !== '' && fetchSite !== 'same-origin') {
    return { ok: false, status: 403, message: '写接口仅允许同源 (same-origin) 请求访问' };
  }
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  if (origin !== undefined && !isAllowedLocalUrlHeader(origin, host)) {
    return { ok: false, status: 403, message: 'Origin 请求头不在本机编辑器同源白名单内' };
  }
  const referer = typeof headers.referer === 'string' ? headers.referer : undefined;
  if (referer !== undefined && !isAllowedLocalUrlHeader(referer, host)) {
    return { ok: false, status: 403, message: 'Referer 请求头不在本机编辑器同源白名单内' };
  }
  if (isWrite && origin === undefined && referer === undefined) {
    return { ok: false, status: 403, message: '写接口必须携带本机同源 Origin 或 Referer' };
  }
  return { ok: true };
}

export function readJsonBodyFromStream(
  req: {
    headers?: Record<string, string | string[] | undefined>;
    on: (event: string, listener: (...args: any[]) => void) => any;
  },
  maxBytes = MAX_CONFIG_BODY_BYTES,
): Promise<any> {
  const declaredLength = Number(req.headers?.['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return Promise.reject(new ApiValidationError(413, '请求体超过 16MB 上限'));
  }
  return new Promise<any>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        settled = true;
        reject(new ApiValidationError(413, '请求体超过 16MB 上限'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : '';
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

/**
 * 校验并归约配置写入相对路径，强制约束位于 config/game-data/ 目录内、仅 .json 后缀且归属白名单分类目录。
 */
function resolveSafeConfigWritePath(relInput: string, expectedSubdir?: string, configDir: string = CONFIG_DIR): string {
  if (typeof relInput !== 'string' || relInput.trim().length === 0 || relInput.includes('\0')) {
    throw new ApiValidationError(400, '配置文件路径不能为空或包含非法字符');
  }
  const normalized = relInput.replace(/\\/g, '/').replace(/^\/+/, '');
  if (path.isAbsolute(relInput)) {
    throw new ApiValidationError(400, `禁止使用绝对路径写入配置: ${relInput}`);
  }
  const segments = normalized.split('/');
  if (segments.some(seg => seg.length === 0 || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    throw new ApiValidationError(400, `禁止路径穿越或隐藏目录写入: ${relInput}`);
  }
  if (!normalized.toLowerCase().endsWith('.json')) {
    throw new ApiValidationError(400, `仅允许写入 .json 配置文件: ${relInput}`);
  }

  if (segments.length === 1) {
    if (!ALLOWED_ROOT_FILES.has(segments[0])) {
      throw new ApiValidationError(403, `禁止写入非白名单根目录文件: ${relInput}`);
    }
    if (expectedSubdir) {
      throw new ApiValidationError(400, `分类 ${expectedSubdir} 不允许写入根目录文件 ${relInput}`);
    }
  } else {
    const topDir = segments[0];
    if (!ALLOWED_CONFIG_SUBDIRS.has(topDir)) {
      throw new ApiValidationError(403, `禁止写入非白名单配置子目录: ${relInput}`);
    }
    if (expectedSubdir && topDir !== expectedSubdir) {
      throw new ApiValidationError(400, `文件 ${relInput} 不属于预期目录 ${expectedSubdir}/`);
    }
  }

  const resolved = path.resolve(configDir, normalized);
  const configPrefix = configDir.endsWith(path.sep) ? configDir : configDir + path.sep;
  if (!resolved.startsWith(configPrefix)) {
    throw new ApiValidationError(403, `目标路径越界 config/game-data: ${relInput}`);
  }
  return resolved;
}

// 递归查找目录下的所有 json 文件（相对路径）
async function getAllJsonFiles(dir: string, baseDir: string = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await getAllJsonFiles(fullPath, baseDir)));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(path.relative(baseDir, fullPath).replace(/\\/g, '/'));
    }
  }
  return files;
}

async function createSnapshotBackup(): Promise<{ count: number; timestamp: string }> {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const relativeFiles = await getAllJsonFiles(CONFIG_DIR);
  let count = 0;
  for (const rel of relativeFiles) {
    const src = path.join(CONFIG_DIR, rel);
    const dstDir = path.join(BACKUP_DIR, path.dirname(rel));
    await fs.mkdir(dstDir, { recursive: true });
    const dst = path.join(BACKUP_DIR, rel + '.' + timestamp + '.bak');
    try { await fs.writeFile(dst, await fs.readFile(src, 'utf-8'), 'utf-8'); count++; } catch {}
  }
  return { count, timestamp };
}

function groupAndValidateCategoryItems(cat: string, items: any[], configDir: string = CONFIG_DIR): Record<string, any[]> {
  const groups: Record<string, any[]> = {};
  items.forEach(item => {
    const source = typeof item._sourceFile === 'string' && item._sourceFile.trim() ? item._sourceFile.trim() : (cat + '/default.json');
    resolveSafeConfigWritePath(source, cat, configDir);
    if (!groups[source]) groups[source] = [];
    const cleanItem = { ...item };
    delete cleanItem._sourceFile;
    groups[source].push(cleanItem);
  });
  return groups;
}

export async function validateOmittedCategorySubfiles(
  cat: string,
  groups: Record<string, any[]>,
  configDir: string = CONFIG_DIR,
): Promise<string[]> {
  const catDir = path.join(configDir, cat);
  let existingFiles: string[] = [];
  try {
    if ((await fs.stat(catDir)).isDirectory()) {
      existingFiles = await getAllJsonFiles(catDir, configDir);
    }
  } catch {}
  for (const existingRel of existingFiles) {
    if (!(existingRel in groups)) {
      const existingPath = resolveSafeConfigWritePath(existingRel, cat, configDir);
      const raw = await fs.readFile(existingPath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (e: any) {
        throw new ApiValidationError(500, `拒绝覆盖损坏的子配表文件 (${existingRel}): ${e?.message || 'JSON 解析失败'}`);
      }
      if (!Array.isArray(parsed)) {
        throw new ApiValidationError(500, `拒绝覆盖非数组子配表文件 (${existingRel}): 顶层必须为 JSON 数组`);
      }
    }
  }
  return existingFiles;
}

export async function writeCategoryGroups(
  cat: string,
  groups: Record<string, any[]>,
  configDir: string = CONFIG_DIR,
  prevalidatedExistingFiles?: string[],
): Promise<void> {
  const existingFiles = prevalidatedExistingFiles ?? await validateOmittedCategorySubfiles(cat, groups, configDir);
  for (const [sourceRel, groupItems] of Object.entries(groups)) {
    const targetPath = resolveSafeConfigWritePath(sourceRel, cat, configDir);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, JSON.stringify(groupItems, null, 2) + '\n', 'utf-8');
  }
  for (const existingRel of existingFiles) {
    if (!(existingRel in groups)) {
      await fs.writeFile(resolveSafeConfigWritePath(existingRel, cat, configDir), '[]\n', 'utf-8');
    }
  }
}

export async function loadAllConfigsFromDir(configDir: string = CONFIG_DIR): Promise<{
  ok: true;
  data: Record<string, any>;
}> {
  const relativeFiles = await getAllJsonFiles(configDir);
  const categoryMap: Record<string, any[]> = {
    'actions.json': [],
    'items.json': [],
    'abilities.json': [],
    'equipment.json': [],
    'monsters.json': [],
    'encounters.json': [],
    'maps.json': [],
    'buildings.json': [],
    'dungeons.json': [],
  };

  let manifestData: any = null;
  let expectedData: any = null;

  for (const rel of relativeFiles) {
    const catKey = `${rel.split('/')[0]}.json`;
    if (rel !== 'manifest.json' && rel !== 'expected-attributes.json' && !Object.hasOwn(categoryMap, catKey)) continue;
    const fullPath = path.join(configDir, rel);
    const content = await fs.readFile(fullPath, 'utf-8');
    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch (e: any) {
      throw new ApiValidationError(500, `配表 JSON 解析失败 (${rel}): ${e?.message || '非法 JSON'}`);
    }
    if (rel === 'manifest.json') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ApiValidationError(500, `根配置文件顶层必须为 JSON 对象 (${rel})`);
      }
      manifestData = parsed;
    } else if (rel === 'expected-attributes.json') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ApiValidationError(500, `根配置文件顶层必须为 JSON 对象 (${rel})`);
      }
      expectedData = parsed;
    } else {
      if (!Array.isArray(parsed)) {
        throw new ApiValidationError(500, `分类子配表顶层必须为 JSON 数组 (${rel})`);
      }
      for (let idx = 0; idx < parsed.length; idx++) {
        const item = parsed[idx];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new ApiValidationError(500, `分类子配表条目必须为 JSON 对象 (${rel}[${idx}])`);
        }
        // 地图编辑器只引用这两张表的索引，完整数据仍由 DataTool 在磁盘上校验。
        if (catKey === 'dungeons.json') {
          const { id, name, nodeId, tier, baseLevel } = item;
          categoryMap[catKey].push({ id, name, nodeId, tier, baseLevel });
        } else if (catKey === 'buildings.json') {
          const { id, name, category } = item;
          categoryMap[catKey].push({ id, name, category });
        } else {
          categoryMap[catKey].push({ ...item, _sourceFile: rel });
        }
      }
    }
  }

  if (manifestData === null || expectedData === null) {
    throw new ApiValidationError(500, `缺少根配置文件 ${manifestData === null ? 'manifest.json' : 'expected-attributes.json'}`);
  }
  return {
    ok: true,
    data: { 'manifest.json': manifestData, 'expected-attributes.json': expectedData, ...categoryMap },
  };
}

export async function loadSingleConfigFromDir(
  filename: string,
  configDir: string = CONFIG_DIR,
): Promise<{ ok: true; filename: string; data: any }> {
  if (!filename || filename.includes('/') || filename.includes('\\') || !filename.endsWith('.json')) {
    throw new ApiValidationError(400, '非法的配置分类文件名');
  }
  if (ALLOWED_ROOT_FILES.has(filename)) {
    const filePath = resolveSafeConfigWritePath(filename, undefined, configDir);
    const content = await fs.readFile(filePath, 'utf-8');
    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch (e: any) {
      throw new ApiValidationError(500, `配表 JSON 解析失败 (${filename}): ${e?.message || '非法 JSON'}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ApiValidationError(500, `根配置文件顶层必须为 JSON 对象 (${filename})`);
    }
    return { ok: true, filename, data: parsed };
  }
  const cat = filename.replace(/\.json$/, '');
  if (!ALLOWED_CONFIG_SUBDIRS.has(cat)) {
    throw new ApiValidationError(403, '禁止读取非白名单配置分类: ' + filename);
  }
  const catDir = path.join(configDir, cat);
  let subFiles: string[] = [];
  try {
    if ((await fs.stat(catDir)).isDirectory()) {
      subFiles = await getAllJsonFiles(catDir, configDir);
    }
  } catch {}
  const items: any[] = [];
  for (const rel of subFiles) {
    const fullPath = path.join(configDir, rel);
    const content = await fs.readFile(fullPath, 'utf-8');
    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch (e: any) {
      throw new ApiValidationError(500, `配表 JSON 解析失败 (${rel}): ${e?.message || '非法 JSON'}`);
    }
    if (!Array.isArray(parsed)) {
      throw new ApiValidationError(500, `分类子配表顶层必须为 JSON 数组 (${rel})`);
    }
    for (let idx = 0; idx < parsed.length; idx++) {
      const item = parsed[idx];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ApiValidationError(500, `分类子配表条目必须为 JSON 对象 (${rel}[${idx}])`);
      }
      items.push({ ...item, _sourceFile: rel });
    }
  }
  return { ok: true, filename, data: items };
}

function configStoragePlugin(): Plugin {
  return {
    name: 'daohua-config-storage-plugin',
    configResolved(config) {
      if (config.command !== 'serve') return;
      // 在合并命令行参数后检查，插件接入本地配表时禁止将开发或预览服务暴露到局域网。
      const hosts = [config.server.host, config.preview.host];
      if (hosts.some(host => typeof host !== 'string' || !isLoopbackHostName(host))) {
        throw new Error('配表编辑器仅允许监听本机回环地址');
      }
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawPath = (req.url || '').split('?')[0];
        if (!rawPath.startsWith('/api/config')) {
          return next();
        }

        res.setHeader('Cache-Control', 'no-store');
        const sendJson = (data: any, status = 200) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(data));
        };

        const sendError = (msg: string, status = 400) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: msg }));
        };

        // 严格本机隔离校验：防止局域网暴露或跨站网页通过 localhost CSRF 读写仓库配表
        if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
          return sendError('禁止非本机回环连接访问配表编辑器接口', 403);
        }
        const headerCheck = validateConfigWriteSecurityHeaders(req.method, req.headers);
        if (!headerCheck.ok) {
          return sendError(headerCheck.message, headerCheck.status);
        }

        const url = new URL(req.url || '', 'http://127.0.0.1');

        const readJsonBody = () => readJsonBodyFromStream(req, MAX_CONFIG_BODY_BYTES);

        try {
          // 1. GET /api/config/all - 读取全部配置文件及分类汇总
          if (req.method === 'GET' && url.pathname === '/api/config/all') {
            return sendJson(await loadAllConfigsFromDir(CONFIG_DIR));
          }

          // 1b. GET /api/config/file/:filename - 读取单个根配置或分类聚合配置（损坏或非数组严格 fail-closed 500）
          if (req.method === 'GET' && url.pathname.startsWith('/api/config/file/')) {
            const filename = decodeURIComponent(url.pathname.replace('/api/config/file/', ''));
            return sendJson(await loadSingleConfigFromDir(filename, CONFIG_DIR));
          }

          // 2. POST /api/config/save-all - 批量写回全量配置文件（保持原目录树结构与文件归属）
          if (req.method === 'POST' && url.pathname === '/api/config/save-all') {
            const body = await readJsonBody();
            const filesMap = body.files as Record<string, any>;
            if (!filesMap || typeof filesMap !== 'object') {
              return sendError('缺少 files 字典数据');
            }

            const categoryGroups = new Map<string, Record<string, any[]>>();
            const prevalidatedExisting = new Map<string, string[]>();
            for (const cat of ALLOWED_CONFIG_SUBDIRS) {
              const items = filesMap[cat + '.json'];
              if (Array.isArray(items)) {
                const groups = groupAndValidateCategoryItems(cat, items);
                prevalidatedExisting.set(cat, await validateOmittedCategorySubfiles(cat, groups));
                categoryGroups.set(cat, groups);
              }
            }
            for (const rootFile of ALLOWED_ROOT_FILES) {
              if (filesMap[rootFile] !== undefined) resolveSafeConfigWritePath(rootFile);
            }
            await createSnapshotBackup();
            for (const rootFile of ALLOWED_ROOT_FILES) {
              if (filesMap[rootFile] !== undefined) {
                await fs.writeFile(resolveSafeConfigWritePath(rootFile), JSON.stringify(filesMap[rootFile], null, 2) + '\n', 'utf-8');
              }
            }
            for (const [cat, groups] of categoryGroups.entries()) {
              await writeCategoryGroups(cat, groups, CONFIG_DIR, prevalidatedExisting.get(cat));
            }
            return sendJson({ ok: true, message: '全量配置文件已成功按目录结构写回磁盘并建立快照备份' });
          }

          // 3. POST /api/config/file/:filename - 保存单个文件
          if (req.method === 'POST' && url.pathname.startsWith('/api/config/file/')) {
            const filename = decodeURIComponent(url.pathname.replace('/api/config/file/', ''));
            if (!filename || filename.includes('/') || filename.includes('\\') || !filename.endsWith('.json')) {
              return sendError('非法的配置分类文件名', 400);
            }
            const body = await readJsonBody();
            const data = body.data;

            if (ALLOWED_ROOT_FILES.has(filename)) {
              if (!data || typeof data !== 'object' || Array.isArray(data)) return sendError('保存根目录配置时 data 必须为对象', 400);
              const filePath = resolveSafeConfigWritePath(filename);
              await createSnapshotBackup();
              await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
            } else if (Array.isArray(data)) {
              const cat = filename.replace(/\.json$/, '');
              if (!ALLOWED_CONFIG_SUBDIRS.has(cat)) return sendError('禁止写入非白名单配置分类: ' + filename, 403);
              const groups = groupAndValidateCategoryItems(cat, data);
              const existingFiles = await validateOmittedCategorySubfiles(cat, groups);
              await createSnapshotBackup();
              await writeCategoryGroups(cat, groups, CONFIG_DIR, existingFiles);
            } else {
              return sendError('保存单类配置时 data 必须为数组', 400);
            }

            return sendJson({ ok: true, filename, message: `已成功保存 ${filename}` });
          }

          // 4. POST /api/config/validate - 调用领域层 DataTool 严格校验
          if (req.method === 'POST' && url.pathname === '/api/config/validate') {
            try {
              const rootDir = path.resolve(CURRENT_DIR, '../..');
              const { stdout, stderr } = await execAsync('dotnet run --project src/DataTool -- validate config/game-data --strict', {
                cwd: rootDir
              });
              let parsed: any = null;
              try {
                parsed = JSON.parse(stdout);
              } catch {
                parsed = { raw: stdout };
              }
              return sendJson({ ok: true, output: parsed, rawStdout: stdout, rawStderr: stderr });
            } catch (err: any) {
              return sendJson({ ok: false, error: err.message, stderr: err.stderr, stdout: err.stdout }, 200);
            }
          }

          // 5. POST /api/config/backup - 手动创建备份
          if (req.method === 'POST' && url.pathname === '/api/config/backup') {
            const { count, timestamp } = await createSnapshotBackup();
            return sendJson({ ok: true, count, timestamp, message: '已备份 ' + count + ' 个配置文件' });
          }

          return sendError('未知 API 端点: ' + url.pathname, 404);
        } catch (err: any) {
          if (err instanceof ApiValidationError) {
            return sendError(err.message, err.status);
          }
          console.error('Config API error:', err);
          return sendError(err.message || '内部处理错误', 500);
        }
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), configStoragePlugin()],
  server: {
    port: 5199,
    strictPort: true,
    host: '127.0.0.1',
    cors: false,
    fs: { strict: true, allow: [CURRENT_DIR] },
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**', '**/vendor/**', '**/bin/**', '**/obj/**', '**/dist/**']
    }
  },
  preview: { host: '127.0.0.1', cors: false }
});
