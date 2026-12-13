# DaoHuaPixelFX 双缓冲像素引擎 API 速查

真源实现位于 `docs/design/战斗演武画廊/v2/engine/pixelfx-core.js`，挂载于 `window.DaoHuaPixelFX`。

---

## 1. `env` 战场坐标契约（`create(env)` 入参）

| 字段 | 类型与含义 |
| --- | --- |
| `env.w`, `env.h` | 当前像素逻辑网格宽高（例如横屏 `~306×364`、竖屏全屏 `~214×549`，已按 `pixelScale` 缩放） |
| `env.pixelScale` | 当前像素倍率（`2 / 3 / 4`） |
| `env.isPortrait` | 是否处于竖屏模式（常用缩放系数 `sK = env.isPortrait ? 0.86 : 1.08`） |
| `env.seed` | 本次施法确定性种子，传给 `new Rng(env.seed)` |
| `env.dir` | 攻击方向：`+1`（左打右）或 `-1`（右打左） |
| `env.origin` | 施法者锚点：`{ id, x, y, headY, footY, w, h, dir, frontX }` |
| `env.primaryTarget` | 主目标锚点：`{ id, x, y, headY, footY, w, h }` |
| `env.secondaryTargets` | 次要受击目标数组（不含主目标） |
| `env.targets` | 全部受击目标数组（`[primaryTarget, ...secondaryTargets]`） |
| `env.targetBounds` | **全敌阵 2D 包围盒**：`{ minX, maxX, cx, cy, spanW, halfW, spanH, halfH, minY, maxY, headY, footY, count }` — 群攻主体尺度唯一真源 |
| `env.hit(info)` | 触发 UI 打击反馈：`{ casterAction, casterId, stop, shake, amp, targetIds, skin, damage, heal, shield, crit, badge }` |

`skin` 可选值：`'gold'` | `'ice'` | `'burn'` | `'lightning'` | `'void'` | `'heal'`。

---

## 2. 双层渲染接口与 `Painter` 原语

引擎维护两套独立帧缓冲（均包含 `color: Uint32Array` 实色层与 `light: Uint32Array` 加法发光层）：
- `drawBack(p, t)`：渲染在**单位卡片背后**（地面光影、焦土、地裂、后半圆环、水纹后半、压境乌云、后景公转火星）。
- `draw(p, t)`：渲染在**单位卡片前方**（刀弧、光枪、龙卷、海啸、陨火、前半圆环、前景火星与过曝英雄帧）。

### 常用绘制原语（`p` 为 `Painter` 实例）

| 方法 | 说明与性能注意 |
| --- | --- |
| `p.px(x, y, col)` / `p.dot(x, y, col, a)` | 单像素实色 / 带透明度混合写入 |
| `p.line(x0, y0, x1, y1, col, a)` | 锐利像素直线 |
| `p.beam(x0, y0, x1, y1, w, colOrFn, aOrFn)` | 粗细可控的渐变光束/剑身（`colFn(u, v)`，`u` 沿长度、`v` 距中轴 `0..1`） |
| `p.circle(cx, cy, r, colOrFn, aOrFn)` / `p.disc(...)` | 实心圆（纯色走无旋转快速扫描线；禁止全屏超大半径 `disc` 当暗幕） |
| `p.ring(cx, cy, r, w, colOrFn, aOrFn)` | 空心环（冲击波/音爆环） |
| `p.glow(x, y, r, col, k)` | 无 `sqrt` 四次衰减 `(1-d²)²` 加法光晕；大主体上应每隔 `16~24px` 稀疏打点，强度 `0.2~0.48` 避免烧成死白 |
| `p.glowLine(x0, y0, x1, y1, r, col, k)` | 沿线段自动稀疏打 `glow` |
| `p.shade(x0, y0, x1, y1, fn)` | 自定义逐像素着色器 `fn(x, y, out)`；热循环中**必须先做平方距离预剪枝**再算 `Math.sqrt/atan2` |
| `p.C` / `p.w` / `p.h` | 直写 `Uint32Array` 颜色缓冲（供超大纵深体渲染如吞天火风暴、海啸水墙、遮天巨山印使用） |

---

## 3. 粒子、光照与内置高级图元

### 粒子与物理系统
- **`new Particles({ rng, ground, sparks })`**：
  - 类型枚举 `FX.P`：`SPARK`（重力弹跳火星）、`FIRE`（体积膨胀火球，支持标志 `PF.SMOKES` / `PF.BIG`）、`SMOKE`（体积烟尘）、`EMBER`（飘浮闪烁余烬）、`MOTE`（光尘/剑屑）、`STAR`（闪烁十字星芒）、`STREAK`（向心/高速拉丝线）、`GRIT`（重力弹跳碎砾）、`FLAKE`（飞沫/冰屑）、`VAPOUR`（寒气薄雾）。
  - `ps.spawn(kind, x, y, vx, vy, life, col, size, rot, flags)`、`ps.update(dt)`、`ps.draw(p, 'back' | 'front')`。
- **`new Bits({ ground })`**：带旋转与地面反弹的物理碎块（`FX.B.CHUNK`），配 `stoneShape(R)` + `drawRock(...)` 画刻面巨岩。
- **`new Lights()`**：自动衰减的瞬时加法光点池，`lights.add(x, y, r, col, k, life)`。
- **玄水套件**：`WaterDrops`（3D 抛物线物理水珠，落地回调生涟漪）、`WaterRipples`（椭圆扩散水纹）、`WaterMist`（海雾）、`waterBillow`（翻滚雪白浪沫球）。

### 常用视觉工具与调色板
- **调色板 `FX.PAL`**：`explosion`、`fire`、`water`、`ice`、`thunder`（别名 `lightning`）、`volt`、`earth`、`magma`、`void`、`heal`、`gold`、`metal`、`star`，用 `fit(pal, n)` 重采样到 `n` 阶 `Uint32` 色带；内置常量 `FX.WHITE`、`FX.BLACK`，颜色工具 `hex('#rrggbb')`、`rgb(r,g,b)`、`mix(c1,c2,t)`、`scale(c,k)`。
- **常用修仙符阵与状态原语**：
  - `drawTalismanPaper(p, cx, cy, w, h, rot, paperCol, borderCol, inkCol, glowCol, alpha)`：旋转道家朱砂灵符；
  - `drawBaguaArray(p, cx, cy, rx, ry, rot, colMain, colBright, alpha, sides)`：地面透视旋转八卦/六芒大阵；
  - `drawGlyphIcon(p, cx, cy, kind, size, colMain, colBright, alpha)`：`thunder / eye / clock / shield / sword / crack / plus / diamond` 状态徽记；
  - **双态常驻支持**：在 `register({...})` 中补充 `createPersistent(env)`（返回 `{ drawBack(p, t, anc), draw(p, t, anc), countParticles() }`），即可在爆发的同时自动挂载动态锚点跟随的常驻环绕 Buff / 地面阵盘 / 心法周天。
- **高频构图函数**：
  - `band(p, cx, cy, rx, sy, w, a, ramp, maskFn, whiteFlash)`：透视地面波纹环（`maskFn: g => Math.sin(g) < 0` 画后半、`>= 0` 画前半）；
  - `sparkle(p, x, y, r, cCore, cHalo, a)` / `flare(p, x, y, r, a, ramp)`：十字星闪与八向星爆；
  - `zigzag(R, x0, y0, x1, y1, jitter, detail)` + `strokeBolt` / `crackleBolt`：分叉闪电链；
  - `flameTongue` / `floorLight` / `scorchFloor`：跳动火舌、地面热浪与焦土灼痕；
  - `floorCrack(R, dir, len)` + `spikeLook(R)` + `drawSpike(...)`：熔金地裂与刻面破土岩刺；
  - `unlight(p, cx, cy, r, k)` + `halo(...)`：吸光纯黑奇点与爱因斯坦光环（用于虚空/归虚类技能）。
- **数学与缓动**：`clamp`、`smooth`、`lerp`、`ease.{outExpo, outCubic, outQuad, inQuad, inOutQuad, outSine, outBack}`、`noise`、`noise2`、`pnoise`、`TAU`。

---

## 4. 性能红线编码清单

1. **超大纵深体渲染（高度 `> 170px`）自动 `stepY = 2` 双行直写 `p.C`**：像素块风格下肉眼几乎无损，性能直接翻倍。
2. **自定义 `shade` 必加无 `sqrt` 早退**：先算 `r2 = lx*lx + ly*ly`，跳过外接矩形内 ~85% 无关像素，再进入 `atan2` 与 `pow`。
3. **单招 `glow` 预算控制**：禁止每行像素都调 `p.glow`，长柱/巨墙按每 `16~24px` 稀疏打点，轨道火星按 `i % 2 === 0` 或 `i % 3 === 0` 打微光。
4. **不在粒子 `update` 中做 DOM 读取或大数组重建**：`env` 坐标在 `create(env)` 阶段一次性读完缓存。
