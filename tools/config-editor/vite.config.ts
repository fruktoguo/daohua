// ==============================================================================
// 文件名称: vite.config.ts
// 主要职责: 配置编辑器 Vite 架构与 Node.js 本地文件读写 / 领域校验 API 中间件
// ==============================================================================

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ApiValidationError, createConfigStorage } from './configStorage.ts';

export { ApiValidationError, loadAllConfigsFromDir, loadSingleConfigFromDir, validateOmittedCategorySubfiles } from './configStorage.ts';

const execAsync = promisify(execFile);
const CURRENT_DIR = typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(CURRENT_DIR, '../..');

export const MAX_CONFIG_BODY_BYTES = 16 * 1024 * 1024;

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
        resolve(JSON.parse(body));
      } catch {
        reject(new ApiValidationError(400, '请求体必须是有效 JSON'));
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
      const storage = createConfigStorage(PROJECT_DIR);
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
            return sendJson(await storage.load());
          }

          // 1b. GET /api/config/file/:filename - 读取单个根配置或分类聚合配置（损坏或非数组严格 fail-closed 500）
          if (req.method === 'GET' && url.pathname.startsWith('/api/config/file/')) {
            const filename = decodeURIComponent(url.pathname.replace('/api/config/file/', ''));
            return sendJson(await storage.file(filename));
          }

          if (req.method === 'POST' && (url.pathname === '/api/config/save-all' || url.pathname.startsWith('/api/config/file/'))) {
            if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
              return sendError('请使用 application/json 保存配表', 415);
            }
            const body = await readJsonBody();
            if (url.pathname === '/api/config/save-all') {
              return sendJson(await storage.save(body?.files, body?.revisions));
            }
            const name = decodeURIComponent(url.pathname.slice('/api/config/file/'.length));
            return sendJson(await storage.save({ [name]: body?.data }, { [name]: body?.revision }));
          }

          // 4. POST /api/config/validate - 调用领域层 DataTool 严格校验
          if (req.method === 'POST' && url.pathname === '/api/config/validate') {
            try {
              const { stdout, stderr } = await storage.validate(() => execAsync('dotnet',
                ['run', '--project', 'src/DataTool', '--', 'validate', 'config/game-data', '--strict'],
                { cwd: PROJECT_DIR, windowsHide: true }));
              let parsed: any = null;
              try {
                parsed = JSON.parse(stdout);
              } catch {
                parsed = { raw: stdout };
              }
              return sendJson({ ok: true, output: parsed, stderr });
            } catch (err: any) {
              if (err instanceof ApiValidationError) throw err;
              const error = err.stderr?.trim() || err.stdout?.trim() || err.message;
              return sendJson({ ok: false, error });
            }
          }

          // 5. POST /api/config/backup - 手动创建备份
          if (req.method === 'POST' && url.pathname === '/api/config/backup') {
            const { count, timestamp } = await storage.backup();
            return sendJson({ ok: true, count, timestamp, message: `已备份 ${count} 个配置文件至 output/config-editor/backups/${timestamp}` });
          }

          return sendError('未知 API 端点: ' + url.pathname, 404);
        } catch (err: any) {
          if (err instanceof URIError) return sendError('无效的配置路径');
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
