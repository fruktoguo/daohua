# 《道化太初》游戏资源 HD CDN 与传音图床开发维护指南

> 本文档为《道化太初》550 MB 蜜蜂图床（BeeImg v2）双相册隔离架构、HD 静态资源优先走 CDN（同源自动兜底）、月卡传音表情包托管与开源防蹭边界的权威本地开发手册。

---

## 1. 容量配额划分与物理隔离（总计 550 MB）

| 用途 | 蜜蜂图床相册名 | 线上配额上限 | 管理方式 |
| --- | --- | --- | --- |
| **传音自定义表情包** | `daohua-chat` | **200 MB**（超限自动删至 190 MB 低水位） | 服务端账本表 `social.chat_image_uploads` 全服 `sha256` 去重，超出按 `uploaded_at ASC` 顺序删除最早图片 |
| **游戏 HD 静态资源 CDN** | `daohua-cdn` | **200 MB**（脚本硬闸门） | `scripts/sync-cdn-assets.mjs` 按本地文件 `sha256` 增量同步、`--prune` 自动清理旧图 |
| **个人备用** | 独立保留 | **150 MB** | 脚本与服务端绝不触碰，物理隔离 |

---

## 2. 开源与官方部署隔离铁律（严防蹭用 CDN 与密钥泄露）

1. **开源主仓（`DaoHua`）绝对零密钥、零个人 CDN 外链**：
   - 开源主仓中 `frontend/src/private/cdnImpl.ts` 恒导出空清单 `{ version: 0, entries: {} }`；
   - `.gitignore` 已忽略 `.env.*`（含 `.env.beeimg.local`）与 `frontend/src/private-cdn/`；
   - **第三方拉取开源代码自行构建部署时**：后端未配置 `BEEIMG_API_TOKEN`，传音全部走 1 小时临时游客图床；前端缺失 `frontend/src/private-cdn/manifest.json`，构建产物中不包含任何官方 CDN 域名，全部游戏图片自动 100% 走部署者自己的同源静态资源。
2. **官方完整部署注入路径（同反多开私有模块化口径）**：
   - CDN 映射清单 `manifest.json`（仅含 `key -> https://...` 映射，零密钥）与增量锁 `manifest.lock.json` 归档在兄弟私有仓库 `../DaoHua-Private/frontend/cdn/`；
   - `scripts/sync-private-modules.mjs` 在 `dev.sh` / `dev.ps1` / `verify.sh` / `deploy-web-hot.sh` 中自动将 `../DaoHua-Private/frontend/cdn` 以 junction/symlink 挂载至 `frontend/src/private-cdn/`；
   - `frontend/vite.config.ts` 的 `privateCdnManifestRedirect` 插件仅在检测到 `frontend/src/private-cdn/manifest.json` 存在时，在构建期注入真实 HD CDN 映射；
   - `scripts/docker-build-prod.sh` 在生产镜像 staging 时自动把私有仓库提交中的 `../DaoHua-Private/frontend/cdn/` 归档进镜像前端构建上下文。

---

## 3. 新增 / 修改游戏图片资源的标准流程（优先自动走 HD CDN）

### 3.1 自动纳入 HD CDN 的六类资产与优先级

`scripts/sync-cdn-assets.mjs` 会按 **HD 母模优先** 自动扫描以下目录并生成资源键：

| 资源键前缀 | HD 优先扫描顺序（高 → 低） | 同源标清兜底目录 | 前端消费入口 |
| --- | --- | --- | --- |
| `avatar:<id>` | `art/avatars/*.webp` → `frontend/public/avatars/*.webp` | `frontend/public/avatars/*.webp`（128px） | `frontend/src/game/avatarStore.ts` + `CharacterAvatar.tsx` |
| `item:<itemId>` | `art/items/*.webp` → `art/legacy_128/*.webp` → `frontend/src/assets/items/*.webp` | `frontend/src/assets/items/*.webp`（48px） | `frontend/src/game/itemIcons.ts` + `ItemIcon.tsx` / `ItemDisplay.tsx` / `FloatingPopover.tsx` |
| `building:<id>` | `art/buildings/*.webp` → `frontend/src/assets/buildings/*.webp` | `frontend/src/assets/buildings/*.webp` | `frontend/src/game/buildingIcons.ts` |
| `scene:<name>` | `art/scenes/*.webp` → `frontend/src/assets/scenes/*.webp` | `frontend/src/assets/scenes/*.webp` | 场景图片资源（经 `resolveCdnAssetUrl('scene:<name>', localUrl)`） |
| `mascot:<id>` | `art/mascot/*.webp` → `frontend/public/mascot/*.webp` | `frontend/public/mascot/*.webp`（0.5x 标清同拓扑图集） | `frontend/src/mascot/` Live2D 看板娘 WebGL2 渲染器（经 `resolveCdnAssetUrl('mascot:<id>', localUrl)` 跨域加载并支持单图容灾回退） |
| `emote:<qsid>` | `frontend/public/emotes/s<qsid>.gif` | `frontend/public/emotes/s<qsid>.gif` | `frontend/src/game/qqEmojis.ts` + `QqEmoji.tsx` |

> **关键约定**：每次新增或替换立绘、道具/功法图标、建筑图标、场景图或内置表情时：
> 1. 高清优化版 WebP 放进 `art/<类别>/`（作为 CDN HD 源与 Android HD 包母模）；
> 2. 标清小体积兜底版放进对应 `frontend/public/` 或 `frontend/src/assets/` 目录（保证开源部署与 CDN 故障时的同源保底）；
> 3. 执行一条同步命令即可自动增量上传并刷新私有 CDN 清单：
>    ```bash
>    node scripts/sync-cdn-assets.mjs --prune
>    ```
>    脚本会自动读取本地 `.env.beeimg.local` 中的最小权限 Token（仅上传新增或 `sha256` 变动的图片、自动清理被删除/替换的旧图、校验总量不超过 200 MB，并写入 `../DaoHua-Private/frontend/cdn/manifest.json`）。
> 4. 若准备执行 `release-prod.sh` 正式发版或 `deploy-web-hot.sh` 静态热更，均需先把 `../DaoHua-Private/frontend/cdn/` 的变更提交到私有仓库（两脚本均已内置只读 `sync-cdn-assets.mjs --check` 防漏同步门禁，拒绝在锁定版本溯源后改写污染私有仓库工作区）。

### 3.2 新组件/新图片类型如何接入 CDN 优先 + 同源兜底

前端运行时统一收拢在 `frontend/src/game/cdnAssets.ts`：
1. **解析优先地址并注册同源回退**：
   ```ts
   import { applyCdnImageFallback, isCdnAssetUrl, resolveCdnAssetUrl } from '../game/cdnAssets'

   const url = resolveCdnAssetUrl(`scene:${name}`, localUrl) ?? localUrl
   const isHdCdn = isCdnAssetUrl(url)
   ```
2. **渲染 `<img>` 时挂接高清抗锯齿与零重渲染回退**：
   ```tsx
   <img
     src={url}
     data-hd-cdn={isHdCdn ? 'true' : undefined}
     onError={isHdCdn ? (e => applyCdnImageFallback(e.currentTarget)) : undefined}
   />
   ```
3. **双层容灾保障**：
   - `frontend/src/main.tsx` 启动时自动安装 `installCdnImageFallbackWatcher()`（全局捕获阶段监听 `<img>` 的 `error`/`load` 事件），即使子组件未手写 `onError`，任何注册过的 CDN 图加载失败都会原地无缝切回同源标清图并移除 `data-hd-cdn`；
   - **会话级熔断器**：15 秒内累计 ≥ 4 张不同 CDN 图加载失败，自动熔断 5 分钟，整站其余图标/立绘零等待直接走同源；熔断期满或 CDN 加载恢复后自动切回 HD；
   - **画质抗锯齿**：`frontend/src/styles.css` 对 `img[data-hd-cdn="true"]` 与 `https://` CDN 图标自动启用 `image-rendering: auto`，避免高清缩略图在最近邻下产生锯齿；降级到同源 48px 标清图后自动还原 `pixelated`。

---

## 4. 传音图片压缩、月卡分流与 200 MB FIFO 机制

1. **全类型强制压缩（单张硬上限 1 MB）**：
   - `frontend/src/game/chatImageUploadService.ts` + `frontend/src/game/gifCompressor.ts`；
   - 所有静态图（PNG/JPG/WebP/BMP/AVIF 等）上传前一律强制压缩（会员通道优先 WebP，游客通道按游客白名单），单张严格 ≤ `1 MB`；
   - 月卡会员通道上传 GIF 动图时，优先用零依赖 `gifCompressor.ts` 缩尺抽帧量化保动画并压至 ≤ `1 MB`，超限或环境不支持 `ImageDecoder` 时降级静态 WebP。
2. **复制粘贴 vs 添加到表情包分流**：
   - **聊天框 `Ctrl+V` 粘贴发送（`ChatPanel.tsx`）**：不自动加入自定义表情包，一律传 `mode: 'temp'` 走 1 小时临时游客图床；
   - **添加到表情包（右键收藏 / URL 添加 / 表情包面板上传）与收藏过期重传**：传 `mode: 'sticker'`，有效月卡玩家（实时核验 `game.player_projection.monthly_card_expires_at` 与 `game.player_monthly_cards.expires_at`）走服务端 `POST /api/v1/chat/image-upload` 存入 `daohua-chat` 相册；非月卡玩家或未配置后端 Token 的开源服平滑走 1 小时临时图床。
3. **服务端限流与 200 MB FIFO 淘汰**：
   - 单玩家三层持久化限流：**每分钟 5 次 / 每小时 60 次 / 每天 120 次**（`social.chat_image_upload_events` + 建议锁域 31），触限返回 HTTP `429` 明确提示，不绕过限流；
   - 全服按二进制 `sha256` 去重（自愈重传携带 `forceReupload=1` 穿透旧记录）；
   - 总占用超过 `200 MB` 时，服务端串行互斥锁内按 `uploaded_at ASC` 批量调用 `DELETE /api/v2/user/photos` 删除最早图片直至回落至 `190 MB` 低水位。
4. **保留本地 IndexedDB + 过期自动重传**：
   - 无论 1 小时临时图过期还是会员 200 MB 顺序淘汰导致远端 404，只要本地 IndexedDB 保留原图 `Blob`，发前探活与跨端维护均自动静默重传换取新链接并同步多端。

---

## 5. 本地联调与生产环境变量配置

- **Token 最小权限清单（仅需 6 项，严禁多勾账号/订单/令牌写权限）**：
  `basic`、`upload:write`、`user:album:read`、`user:album:write`、`user:photo:read`、`user:photo:write`。
- **本地开发**：仓库根目录放置被 `.gitignore` 忽略的 `.env.beeimg.local`（`dev-hot.mjs` 与 `sync-cdn-assets.mjs` 均会自动读取）：
  ```dotenv
  BEEIMG_API_TOKEN=<最小权限Token>
  BEEIMG_STORAGE_ID=18
  BEEIMG_CHAT_ALBUM_ID=<daohua-chat相册ID>
  BEEIMG_CHAT_ALBUM_NAME=daohua-chat
  BEEIMG_CDN_ALBUM_ID=<daohua-cdn相册ID>
  BEEIMG_CDN_ALBUM_NAME=daohua-cdn
  ```
- **正式生产宿主机**：在 `/opt/daohua/daohua.env` 补充相同环境变量（已通过 `deploy/compose.prod.yaml` 透传给 `daohua-app`，开源部署留空即可正常运行）。

## 高清物品图标分页与缓存

- 同步时对有前端单图的高清物品、装备、功法、书卷分组，每页 4×4 个 128px 格，透明居中，WebP q90。仅有标清的条目及其他类别仍用单图。生成变动页需要 `python`（Python 3 + Pillow，启用 WebP）。无需在客户端安装 Python。
- 私有锁按页记录槽位及源指纹；保留已有位置，删除留空，新增先填同组空位。请保留锁文件，否则可能重新分配。未变页不重编码、不上传；变动页文件名带内容摘要。浏览器按 CDN 的 HTTP 缓存策略复用，清缓存、过期、缓存被回收时仍会重下。
- 运行清单仍按原资源键寻址。`#dh-slot-0` 至 `#dh-slot-15` 标记裁切位置，片段不发给服务器，不要移除或追加全局版本号。列表按需加载。不支持 `object-view-box` 的浏览器直接用同源单图。整页失败按一个故障计数，每格分别回退。
- 首次转换先 `--dry-run` 查看页数、体积和陈旧项。`--prune` 会删除旧单图或旧页，可能影响仍在使用旧清单的客户端，须经授权。保留旧客户端缓存窗口时先不加 `--prune` 同步，并自行留存旧锁以备后续清理。Android HD 包和开源部署仍使用独立文件。
