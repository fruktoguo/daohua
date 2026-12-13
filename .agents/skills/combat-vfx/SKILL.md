---
name: combat-vfx
description: >-
  《道化太初》战斗视觉特效设计与实现工作流（基于 PixelFX 双缓冲像素引擎与战斗演武画廊 V2）。
  适用于新增、重写、优化或验收技能/普攻/护盾/治疗/群攻等战斗视觉特效（「写技能特效」「加战斗特效」「优化某技能特效」「扩充演武画廊 V2」「像素战斗特效」）。
  强制执行原著招式本色还原、<=0.60s 极速节奏、精准起终点与主/次目标分层、全阵地 2D 大尺度群攻主体 + 次要目标独立受击特效、高密粒子与低帧耗性能红线，以及离线审片图 + 浏览器横竖屏全屏双层闭环验收。
  不适用于战斗数值配平（用 data-designer）或玩法机制/触发器/Buff 结算逻辑（用 special-effects）。
---

# 道化太初 · 战斗视觉特效规范（PixelFX）

本 Skill 沉淀《道化太初》战斗演武画廊 V2（`docs/design/战斗演武画廊/v2/`）及 PixelFX 双缓冲像素引擎的战斗特效全流程设计与验收标准。任何新增、重写或调优战斗特效的任务均须严格按以下 6 步闭环执行。

> 引擎 API 与调色板速查见 [references/pixelfx-api.md](references/pixelfx-api.md)；
> 5 类目标模式模板与高频视觉/性能踩坑库见 [references/archetypes-and-pitfalls.md](references/archetypes-and-pitfalls.md)。

---

## 一、六大不可违背的核心红线

1. **严格还原原著招式本色（禁止望文生义）**
   - 写特效前**必须**先查技能真源（`config/game-data/` 配表、`docs/design/总纲/` 或旧版 `docs/design/战斗演武画廊/vfx/abilities/`），明确该技能的**五行属性、武器/法术形态、施法意象、目标模式（单体/双目标/连锁/全敌/自身/单友）**。
   - 剑诀必须有剑形（剑弧、带护手剑格的飞剑、月牙剑气、交叉斩痕），禁止做成冰晶/光球法术；枪技必须体现枪影突刺/折射贯刺，禁止做成流星雨；自身护体必须作用于施法者自身，禁止打向敌方。
2. **硬时长约束：`≤ 0.60s` 极速利落**
   - 所有技能 `duration` 严格控制在 **`0.52s ~ 0.60s`**（引擎 `PixelStage.spawn` 硬封顶 `0.60s`），禁止拖泥带水。
   - 在 `0.60s` 内完整走完 **蓄力/弹道 → 爆发英雄帧 + 顿帧/震屏 → 次要目标波及 → 余势粒子自然淡出**，结束时画面干净无生硬截断。
3. **精准起终点与主/次目标分层**
   - 必须严格使用引擎传入的世界坐标：`env.origin`（施法者起点，含 `frontX/x/y/headY/footY`）、`env.primaryTarget`（主目标）、`env.secondaryTargets`（次要目标数组）、`env.targets`（全体受击目标）、`env.dir`（攻击朝向 `+1/-1`）、`env.targetBounds`（全体受击目标 2D 阵地包围盒）。
   - 禁止硬编码画布中心或假定敌人横向排布。
4. **群攻（AoE）铁律：全阵地大场面主体 + 主目标焦点 + 次要目标独立小特效**
   - **严禁把群攻拆成 N 组相同小技能分砸每个目标**（如 3 颗小火球、3 个小龙卷）。
   - **严禁做成“只罩住主目标一人的小单体 + 旁边顺带溅射小圈”**。
   - **必须**按 `env.targetBounds`（同时覆盖横向 `spanW` 与真实战场 3v3/5v5 的**纵向大纵深 `spanH`**，横屏可达 `220+ px`、竖屏全屏可达 `340+ px`）铺开吞没整片敌方阵地的宏大主体；同时在 `primaryTarget` 叠加最炽白的焦点暴击核，并在每个 `secondaryTarget` 上各自额外绽放清晰可辨的独立受击小特效（如五芒燃魂印、X 交叉剑斩、螺旋水花喷泉、热浪溅爆环、破土刻面岩刺）。
5. **高密度炫酷粒子 + 像素双缓冲美学**
   - 善用 `color`（实色像素层）与 `light`（加法辉光层）分离优势；利用 `drawBack`（单位卡片背后：阴影、地裂、后半火环、水纹涟漪、压境乌云）与 `draw`（单位卡片前景：剑弧、光枪、龙卷、陨火、冲击波、火星/星屑）打造强烈空间前后层次。
   - 常规技能峰值粒子目标 **`120 ~ 320` 粒**（自身护体类可 `60 ~ 120` 粒），综合运用弹跳火星（`P.SPARK`）、飞溅剑屑/光尘（`P.MOTE`）、星芒（`P.STAR`）、翻滚碎石/刻面岩（`Bits` + `drawRock`）、物理水珠与水纹（`WaterDrops` / `WaterRipples`）、体积火焰/黑烟（`P.FIRE` / `P.SMOKE`）与 3D 前后遮挡公转火星带。
6. **严苛性能预算与 0% 休眠**
   - 离线真实 3v3 竖排画布（`220×260`）基准下，单招平均帧耗时控制在 **`≤ 4.0 ms`**（理想 `1.2 ~ 3.2 ms`），确保真实浏览器横竖屏稳定 `60 ~ 144+ FPS`。
   - 所有粒子与光照必须在 `duration` 内自然归零，引擎自动清屏休眠至 `0% CPU`。

---

## 二、标准开发工作流

### 第 1 步：查证原著技能设定与选定目标原型
1. 阅读 `config/game-data/` 或旧版参考（`docs/design/战斗演武画廊/vfx/abilities/`），记录：
   - 技能 ID、中文名、五行归属、视觉意象（武器/元素/意境）、是否带状态（燃魂、麻痹、护盾、治疗等）。
   - `targetMode`：`single` / `singleAlly` / `self` / `twoEnemies` / `chain` / `allEnemies`。
2. 对照 [references/archetypes-and-pitfalls.md](references/archetypes-and-pitfalls.md) 确定本招的：
   - 起点表现（施法聚能/起手残影/引火/海眼/八卦印）；
   - 主体形态（单体刀光/光枪/奇点神盾/丝带玉莲，或覆盖 `targetBounds` 的全阵大场面）；
   - 主目标焦点核 + 次要目标独立小特效；
   - 三段式 `≤ 0.60s` 时间轴。

### 第 2 步：在 `v2/fx/` 编写并注册特效模块
1. 在 `docs/design/战斗演武画廊/v2/fx/` 新增 `NN-<slug>.js`（IIFE，零外部构建依赖，兼容 `file://` 直接打开），调用 `DaoHuaPixelFX.register({...})` 注册，并同步在 `docs/design/战斗演武画廊/v2/index.html` 引入 `<script src="./fx/NN-<slug>.js"></script>`。
2. 必须提供的注册元数据与实例接口：
   - 元数据：`id`、`hotkey`、`name`、`subtitle`、`element`、`elementLabel`、`targetMode`、`glyph`、`accent`、`tags`、`desc`、`duration`（`≤ 0.60`）；
   - 实例方法：`duration`、`update(dt)`、`drawBack(p)`、`draw(p)`、`countParticles()`（返回全部活跃粒子/碎块/水珠/轨道火星总数以便性能 HUD 与基准脚本统计）。
3. 打击反馈联动：在恰当时机通过 `env.hit({...})` 触发施法动作（`casterAction: 'attack' | 'cast'`）、主目标暴击顿帧震屏（`stop: 0.028~0.044`, `shake`, `amp`, `targetIds: [primary.id]`, `crit: true`, `badge`）与次要目标独立受击飘字（`targetIds: secs.map(...)`）。
4. 编写时**强制遵守** [references/pixelfx-api.md](references/pixelfx-api.md) 中的性能优化准则（平方距离预剪枝、大纵深体渲染 `stepY = 2` 双行直写 `p.C`、克制 `glow` 密度防死白过曝）。

### 第 3 步：离线多阵型性能压测与 Contact Sheet 肉眼审片（必跑）
运行 Skill 内置离线脚本，直接模拟**真实竖排 3v3（并刻意将主目标设为最上方极端单位）**、**竖屏全屏大纵深**与 **5v5 双列**：

```powershell
# 全量 3v3 真实竖排战场基准 + 审片图（默认输出到当前 scratch 或指定目录）
node .agents/skills/combat-vfx/scripts/bench-vfx.mjs

# 仅精调单个特效（秒级出图，支持按 id/编号/中文名模糊匹配）
node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --only=火焰风暴 --layout=vertical3v3

# 验证竖屏全屏大纵深（214x549）或 5v5 双列阵型覆盖度
node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --only=火焰风暴 --layout=portrait549
node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --layout=grid5v5
```

**必须执行以下核查**：
1. 终端表格中目标技能 `ok600ms === PASS`，零运行时异常，`avgMs ≤ 4.0`（复杂全阵大招允许 `≤ 4.5`），`maxParticles` 充实饱满。
2. 用 `read_file` **亲自查看生成的 Contact Sheet PNG**（带绿=施法者、红=主目标、橙=次要目标十字锚点），逐帧肉眼检查：
   - 起点、主目标、次要目标是否严丝合缝对准？
   - 群攻在主目标位于最上方时，主体是否依然 100% 吞没中间和最下方的次要目标，且次要目标有清晰独立小特效？
   - 是否有「死白过曝」「对称规则竹编格子」「细长尖塔变形」「收尾高度突然矮塌」等视觉瑕疵？
   - 发现任何瑕疵立即精修并重跑本步骤直到审片图完美。

### 第 4 步：浏览器横屏 & 竖屏全屏实机验收（必跑）
在本地静态服务打开 `docs/design/战斗演武画廊/v2/index.html`（使用内置 `browser` 子代理或用户本地预览页）：
1. 强制刷新确认控制台 **0 error / 0 uncaught pageerror**。
2. 在 **横屏 3v3**（`目标：随机主目标` + `0.45x` 慢镜）下触发新特效，抓拍高潮帧验证与真实立绘卡片的前后遮挡、飘字、血条与光影和谐度。
3. 切到 **竖屏 → 竖屏全屏专注模式（`#btnPortraitFullscreen`）** 下再次触发，验证大纵深（`~214×549`）不偏移、不缩水、不裁切。
4. 切回 **`1.0x` 原速** 触发，确认 ~0.6s 干脆收尾并干净回落至 **`休眠 0% CPU · 粒子 0`**。

---

## 三、常用权威文件路径

| 用途 | 路径 |
| --- | --- |
| 演武画廊 V2 入口与布局样式 | `docs/design/战斗演武画廊/v2/index.html`、`v2.css`、`v2-app.js` |
| PixelFX 双缓冲核心引擎 | `docs/design/战斗演武画廊/v2/engine/pixelfx-core.js` |
| V2 已落地 10 招范本 | `docs/design/战斗演武画廊/v2/fx/01-*.js` ~ `10-*.js` |
| 技能原始设计/旧版参考 | `config/game-data/`、`docs/design/战斗演武画廊/vfx/abilities/` |
| 真实前端战斗舞台参照 | `frontend/src/components/CombatArena.tsx`、`frontend/src/styles/expedition.css` |
| 离线压测与审片图脚本 | `.agents/skills/combat-vfx/scripts/bench-vfx.mjs` |
