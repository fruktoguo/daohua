# TASK-20261215-01 · 青玉莲灯少女 Live2D 看板娘与 CDN 双档图集化集成

- **提出时间**：2026-12-15 14:27:47
- **完成时间**：2026-12-15 15:18:00
- **分类**：前端交互 / Live2D WebGL2 渲染 / CDN 静态资源管线 / 游戏事件联动
- **状态**：✅ 已完成

---

## 1. 背景与目标

从兄弟目录 `../live2d-console` 抽取自研纯 WebGL2 的「青玉莲灯少女」Live2D 模型，解决原模型 93 张 1024×1024 稀疏散图（2.91 MB、~370 MB 显存、93 次请求）不适合线上游戏加载的问题：将全部漫反射与 3D 雕刻法线贴图合并打包为 2 张紧凑图集并托管至蜜蜂图床 CDN，同时在正式前端落地自由悬浮、可拖拽缩放收起、转动幅度严守 ≤ 15° 黄金视觉甜区且深度联动游戏内关键事件的交互式看板娘。

## 2. 关键设计与落地内容

### 2.1 双档同拓扑合图打包与 CDN 同步
- 新增打包脚本 [`scripts/pack-mascot-atlas.py`](../../scripts/pack-mascot-atlas.py)：
  - 对 76 层网格使用的 75 张漫反射 PNG 与 18 张 3D 雕刻法线 PNG 按有效 `bbox` 裁切、偶数像素对齐并做 **6px 边缘外扩（extrude）**，同时将法线贴图展平合入中性正面法线 `(128,128,255)` 不透明底，杜绝双线性过滤接缝与透明区法线跳变；
  - 产出 **HD 母模**（`art/mascot/qingdeng-diffuse.webp` `2048×1498` 429.8 KB + `art/mascot/qingdeng-normal.webp` `1024×1094` 无损 237.9 KB，合计 667.7 KB）与 **0.5x 同源标清兜底**（`frontend/public/mascot/qingdeng-{diffuse,normal}.webp`，合计 206.9 KB），两档共享同一套归一化 UV 清单 `frontend/src/mascot/qingdengModelData.json`（23.8 KB）。
- 扩展 [`scripts/sync-cdn-assets.mjs`](../../scripts/sync-cdn-assets.mjs) 新增 `mascot:` 资产类别并同步至蜜蜂图床 `daohua-cdn`（更新 `../DaoHua-Private/frontend/cdn/manifest.json` 达 663 项、总占用 9.92 / 200 MB），同步更新 [`docs/frontend/cdn-assets.md`](../frontend/cdn-assets.md)。

### 2.2 图集化 WebGL2 引擎与 ≤ 15° 转动幅度收束
- [`frontend/src/mascot/atlasMeshEngine.ts`](../../frontend/src/mascot/atlasMeshEngine.ts)：全帧仅绑定 2 张合图，分离图集 UV (`u_texRect`/`u_normRect`) 与原画布坐标 (`a_canvasUv`)，保留 4 个硬件裁剪 FBO、双关节弯曲手臂、三级莲花灯碰撞求解、3D 法线光照与青玉流萤粒子；内置 CDN 跨域优先 + 同源标清秒切容灾与完整 `dispose()` 资源回收。
- [`frontend/src/mascot/physics.ts`](../../frontend/src/mascot/physics.ts) & [`frontend/src/mascot/motions.ts`](../../frontend/src/mascot/motions.ts)：四层联合限幅（参数表上下限、表情参数缩放、温和鼠标视线跟随与物理通道上限、渲染投影护栏），确保头部与身体任何组合叠加转动均 ≤ 15° 零畸变；新增配合气泡台词的 VBridger 柔和说话口型。

### 2.3 悬浮看板娘 UI、深度游戏事件联动与设置管理
- [`frontend/src/components/MascotWidget.tsx`](../../frontend/src/components/MascotWidget.tsx) + [`frontend/src/styles/mascot.css`](../../frontend/src/styles/mascot.css) + [`frontend/src/mascot/mascotStore.ts`](../../frontend/src/mascot/mascotStore.ts)：
  - 在 [`App.tsx`](../../frontend/src/App.tsx) 以 `lazy()` 独立拆包挂载（116.8 kB / gzip 34 kB），仅进入正式游戏且非挂机伪装模式、设置开启时加载；
  - 桌面端默认右下角展开悬浮，竖屏默认收起为 44px 青玉莲灯浮标，支持自由拖拽钳位、`Alt`+滚轮/微工具条缩放、`FloatingPopover` 表情与动作面板、六部位点击互动、页面切后台停帧零耗电与暗墨/浅宣双主题适配。
- [`frontend/src/mascot/mascotEvents.ts`](../../frontend/src/mascot/mascotEvents.ts)：订阅 `gameStore` / `mailStore` / `checkinStore` 权威状态差分，在境界突破、金丹证道升品、修为圆满待破境、收获稀世珍宝（Q4+ 装备/完整秘籍/觉醒石/高强化品）、斩杀首领、斗法胜负、战斗血危、新仙门传书、每日未签到及静默伴修时主动触发对应表情/动作与修仙气泡台词（带高/常规分级冷却防刷屏）。
- [`SettingsPage.tsx`](../../frontend/src/components/SettingsPage.tsx)「显示」页签新增「青灯伴修」开关、视线跟随开关、修行事件联动开关与位置缩放复位；同步补全 73 条中英双语 i18n 词条并登记至 [`docs/frontend/common-components.md`](../frontend/common-components.md)。

## 3. 验证记录

- **CDN 同步与跨域实测**：`node scripts/sync-cdn-assets.mjs --prune && --check` 全绿（663/663 项对齐），两条新 CDN URL 实测 HTTP 200、`Access-Control-Allow-Origin: *` 且字节数与本地母模 100% 一致无二次压缩。
- **专项单测与前端门禁**：`mascot.test.mjs` 4/4 全绿（含 76 层 UV 校验、极端叠加 ≤ 15° 旋转硬约束、偏好持久化、事件差分与冷却节流）；`check-i18n-keys.mjs` 6673 条 0 缺口；`check-log-markup.mjs` / `check-frontend-contracts.mjs` / `tsc -b && vite build` / `tsconfig.private-impl.json` / `tools/config-editor tsc -b` 全通过。
- **实机浏览器 WebGL2 视觉审片**：四联对比实测（CDN HD 正面、CDN HD 极限右转 `12.0°/7.4°`、CDN HD 浅色主题招手笑眼+口型、同源 SD 兜底左转+Wink）均 `ALL_READY errors=0`、0 控制台错误、0 接缝/黑边。
