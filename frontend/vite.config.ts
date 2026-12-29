import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import JavaScriptObfuscator from 'javascript-obfuscator'

// 私有客户端模块挂载点（scripts/sync-private-modules.mjs 以 junction/symlink 挂载）：
// 存在即完整版构建（impl 重定向到私有实现入口），缺失即开源版（impl 固定为 stub）。
const frontendDir = fileURLToPath(new URL('.', import.meta.url))
const privateImplEntry = resolve(frontendDir, 'src/private-impl/index.ts')
const privateModulesAvailable = existsSync(privateImplEntry)
const privateCdnManifestPath = resolve(frontendDir, 'src/private-cdn/manifest.json')
const VIRTUAL_CDN_MANIFEST_ID = '\0daohua-private-cdn-manifest'

/** 只保护采集和标签互斥代码，避免对游戏高频逻辑引入混淆开销。 */
function accountSignalObfuscation(): Plugin {
  return {
    name: 'daohua-account-signal-obfuscation',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('/src/private-impl/') || id.endsWith('.tsx')) return null
      const result = JavaScriptObfuscator.obfuscate(code, {
        compact: true,
        target: 'browser',
        controlFlowFlattening: true,
        controlFlowFlatteningThreshold: 0.35,
        stringArray: true,
        stringArrayEncoding: ['rc4'],
        stringArrayThreshold: 1,
        renameGlobals: false,
        selfDefending: false,
        debugProtection: false,
        sourceMap: false,
      })
      return { code: result.getObfuscatedCode(), map: null }
    },
  }
}

/** 精确拦截 src/private/index.ts 中的 `./impl` 转发，将其定向到私有挂载入口（避免 alias 误劫持其它目录的 `./impl`）。 */
function privateModuleRedirect(): Plugin {
  return {
    name: 'daohua-private-module-redirect',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        privateModulesAvailable
        && source === './impl'
        && importer?.replace(/\\/g, '/').endsWith('/src/private/index.ts')
      ) {
        return privateImplEntry
      }
      return null
    },
  }
}

/**
 * 精确拦截 src/private/cdnManifest.ts 中的 `./cdnImpl` 转发：
 * - 仅当本机存在被 .gitignore 忽略的私有清单 `src/private-cdn/manifest.json` 时注入真实 HD CDN 映射；
 * - 开源构建缺失该文件时完全不触发，自动打包空清单，避免开源部署者引用或泄露官方 CDN 链接。
 */
function privateCdnManifestRedirect(): Plugin {
  const normalizedManifestPath = privateCdnManifestPath.replace(/\\/g, '/')
  return {
    name: 'daohua-private-cdn-manifest-redirect',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        (source === './cdnImpl' || source === './cdnImpl.ts')
        && importer?.replace(/\\/g, '/').endsWith('/src/private/cdnManifest.ts')
        && existsSync(privateCdnManifestPath)
      ) {
        return VIRTUAL_CDN_MANIFEST_ID
      }
      return null
    },
    load(id) {
      if (id !== VIRTUAL_CDN_MANIFEST_ID) return null
      this.addWatchFile(privateCdnManifestPath)
      if (!existsSync(privateCdnManifestPath)) {
        return 'export const CDN_ASSET_MANIFEST = { version: 0, entries: {} };'
      }
      try {
        const parsed = JSON.parse(readFileSync(privateCdnManifestPath, 'utf8'))
        const normalized = {
          version: typeof parsed?.version === 'number' ? parsed.version : 1,
          generatedAt: typeof parsed?.generatedAt === 'string' ? parsed.generatedAt : undefined,
          entries: parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
        }
        return `export const CDN_ASSET_MANIFEST = ${JSON.stringify(normalized)};`
      } catch {
        return 'export const CDN_ASSET_MANIFEST = { version: 0, entries: {} };'
      }
    },
    handleHotUpdate({ file, server }) {
      if (file.replace(/\\/g, '/') !== normalizedManifestPath) return
      const virtualMod = server.moduleGraph.getModuleById(VIRTUAL_CDN_MANIFEST_ID)
      if (virtualMod) {
        server.moduleGraph.invalidateModule(virtualMod)
      }
      const wrapperId = resolve(frontendDir, 'src/private/cdnManifest.ts').replace(/\\/g, '/')
      const wrapperMod = server.moduleGraph.getModuleById(wrapperId)
      if (wrapperMod) {
        server.moduleGraph.invalidateModule(wrapperMod)
      }
      server.ws.send({ type: 'full-reload' })
      return []
    },
  }
}

export default defineConfig({
  plugins: [privateModuleRedirect(), privateCdnManifestRedirect(), react(), accountSignalObfuscation()],
  // 完整版构建：preserveSymlinks 保留 junction 挂载视图，使私有文件的裸导入（react/zustand）
  // 沿挂载位置向上解析到本仓库 node_modules，而不是 rollup realpath 后的私有仓库物理路径。
  resolve: {
    dedupe: ['react', 'react-dom', 'zustand'],
    ...(privateModulesAvailable ? { preserveSymlinks: true } : {}),
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'zustand'],
    ignoreOutdatedRequests: true,
  },
  server: {
    host: '127.0.0.1',
    port: 15172,
    strictPort: true,
    fs: {
      // 仅授权实际引用的仓库外层资源，避免将本地存档、运维记录和构建目录纳入静态服务。
      allow: [
        frontendDir,
        resolve(frontendDir, '../config/game-data/expected-attributes.json'),
        resolve(frontendDir, '../docs/design/战斗演武画廊/v2/engine'),
        resolve(frontendDir, '../docs/design/战斗演武画廊/v2/fx'),
      ],
    },
    proxy: {
      '/api': 'http://127.0.0.1:5128',
      // 运维面板数据端点并入主端口；面板页面本身（/ops 或 /ops-<hex>）由本 dev server 的 SPA 兜底提供，
      // 因此这里只代理 /ops(-*)?/api 前缀，避免把页面请求也转给后端。
      '^/ops(-[a-zA-Z0-9_-]+)?/api': 'http://127.0.0.1:5128',
      '/ws': {
        target: 'ws://127.0.0.1:5128',
        ws: true,
      },
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    sourcemap: false,
    // 产出 .vite/manifest.json：供 gen-asset-manifest.mjs 生成 /assets/*-HASH → /hd/* HD 别名，
    // Android 壳据此把 hash 图标请求透明改写到 HD 画质包（Web 端不受影响）。
    manifest: true,
    // 图标与节点图像注册表（game/itemIcons.ts、buildingIcons.ts、nodeIcons.ts）在构建期 eager 引用 assets 下的图片。
    // 默认 4KB 以下内联成 base64，会让入口 JS 随图片数量线性膨胀
    // （实测 64 张 64px WebP 约 240KB base64，几乎全部塞进 index.js）。
    // 因此物品/建筑/地图节点图标一律产出独立文件，由浏览器按 URL 缓存；其余资源保持 Vite 默认行为。
    assetsInlineLimit: (filePath: string) =>
      /\/assets\/(items|buildings|nodes)\//.test(filePath.replace(/\\/g, '/')) ? false : undefined,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-dom/client'],
          'vendor-store': ['zustand'],
        },
      },
    },
  },
})
