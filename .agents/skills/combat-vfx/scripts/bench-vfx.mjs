#!/usr/bin/env node
/**
 * 道化太初 · 战斗视觉特效离线 V8 性能基准 + 多阵型 Contact Sheet 审片图生成器
 *
 * 用法（仓库根目录运行）：
 *   node .agents/skills/combat-vfx/scripts/bench-vfx.mjs
 *   node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --only=火焰风暴 --layout=vertical3v3
 *   node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --only=03 --layout=portrait549
 *   node .agents/skills/combat-vfx/scripts/bench-vfx.mjs --layout=grid5v5 --out=./sheet.png
 *
 * 参数说明：
 *   --layout=vertical3v3 | portrait549 | grid5v5  真实战场阵型预设（默认 vertical3v3）
 *   --only=<关键字>                               按技能 id / 中文名 / 1-based 序号过滤
 *   --out=<路径>                                  审片图输出路径（默认系统临时目录，不污染仓库）
 *   --no-png                                      仅跑性能表格不导出图片
 *
 * 锚点十字图例：绿=施法者(origin)  红=主目标(primaryTarget)  橙=次要目标(secondaryTargets)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../..');
const V2_DIR = path.join(REPO_ROOT, 'docs/design/战斗演武画廊/v2');

function parseArgs(argv) {
  const opts = { layout: 'vertical3v3', only: '', category: '', out: '', writePng: true, pixelScale: 2 };
  for (const a of argv) {
    if (a.startsWith('--layout=')) opts.layout = a.slice(9);
    else if (a.startsWith('--only=')) opts.only = a.slice(7);
    else if (a.startsWith('--category=')) opts.category = a.slice(11);
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a.startsWith('--pixel-scale=')) opts.pixelScale = Number(a.slice(14)) || 1;
    else if (a === '--no-png') opts.writePng = false;
  }
  return opts;
}

function writePng(filePath, w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
}

function buildLayout(name) {
  if (name === 'portrait549') {
    return {
      W: 214,
      H: 549,
      isPortrait: true,
      allies: [
        { id: 'ally-0', x: 64, y: 142, footY: 170, headY: 114, w: 34, h: 56 },
        { id: 'ally-1', x: 64, y: 274, footY: 302, headY: 246, w: 34, h: 56 },
        { id: 'ally-2', x: 64, y: 406, footY: 434, headY: 378, w: 34, h: 56 },
      ],
      enemies: [
        { id: 'enemy-0', x: 150, y: 142, footY: 170, headY: 114, w: 34, h: 56 },
        { id: 'enemy-1', x: 150, y: 274, footY: 302, headY: 246, w: 34, h: 56 },
        { id: 'enemy-2', x: 150, y: 406, footY: 434, headY: 378, w: 34, h: 56 },
      ],
    };
  }
  if (name === 'grid5v5') {
    return {
      W: 280,
      H: 260,
      isPortrait: false,
      allies: [
        { id: 'ally-0', x: 46, y: 56, footY: 80, headY: 32, w: 28, h: 48 },
        { id: 'ally-1', x: 46, y: 132, footY: 156, headY: 108, w: 28, h: 48 },
        { id: 'ally-2', x: 46, y: 208, footY: 232, headY: 184, w: 28, h: 48 },
        { id: 'ally-3', x: 92, y: 92, footY: 116, headY: 68, w: 28, h: 48 },
        { id: 'ally-4', x: 92, y: 172, footY: 196, headY: 148, w: 28, h: 48 },
      ],
      enemies: [
        { id: 'enemy-0', x: 188, y: 92, footY: 116, headY: 68, w: 28, h: 48 },
        { id: 'enemy-1', x: 188, y: 172, footY: 196, headY: 148, w: 28, h: 48 },
        { id: 'enemy-2', x: 234, y: 56, footY: 80, headY: 32, w: 28, h: 48 },
        { id: 'enemy-3', x: 234, y: 132, footY: 156, headY: 108, w: 28, h: 48 },
        { id: 'enemy-4', x: 234, y: 208, footY: 232, headY: 184, w: 28, h: 48 },
      ],
    };
  }
  // 默认：严格对齐真实横屏 3v3 竖排比例（306x364 等比 220x260）
  return {
    W: 220,
    H: 260,
    isPortrait: false,
    allies: [
      { id: 'ally-0', x: 58, y: 56, footY: 82, headY: 30, w: 32, h: 52 },
      { id: 'ally-1', x: 58, y: 132, footY: 158, headY: 106, w: 32, h: 52 },
      { id: 'ally-2', x: 58, y: 208, footY: 234, headY: 182, w: 32, h: 52 },
    ],
    enemies: [
      { id: 'enemy-0', x: 162, y: 56, footY: 82, headY: 30, w: 32, h: 52 },
      { id: 'enemy-1', x: 162, y: 132, footY: 158, headY: 106, w: 32, h: 52 },
      { id: 'enemy-2', x: 162, y: 208, footY: 234, headY: 182, w: 32, h: 52 },
    ],
  };
}

const opts = parseArgs(process.argv.slice(2));
const layout = buildLayout(opts.layout);
const { W, H, allies, enemies, isPortrait } = layout;

// 无头最小 DOM 垫片，直接在当前 V8 上下文执行以获得真实 JIT 性能
globalThis.window = globalThis;
globalThis.document = {
  createElement: () => ({
    width: W,
    height: H,
    className: '',
    getContext() {
      return {
        imageSmoothingEnabled: false,
        createImageData(w, h) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData() {},
        clearRect() {},
      };
    },
  }),
};
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};

function loadScript(rel) {
  vm.runInThisContext(fs.readFileSync(path.join(V2_DIR, rel), 'utf8'), { filename: rel });
}

loadScript('engine/pixelfx-core.js');
const fxFiles = fs.readdirSync(path.join(V2_DIR, 'fx')).filter((f) => f.endsWith('.js')).sort();
for (const f of fxFiles) loadScript('fx/' + f);

const FX = globalThis.DaoHuaPixelFX;
const selected = FX.effects
  .map((def, idx) => ({ def, idx: idx + 1 }))
  .filter(({ def, idx }) => {
    if (opts.category && def.category !== opts.category) return false;
    if (!opts.only) return true;
    const q = opts.only.toLowerCase();
    return (
      String(idx) === q ||
      String(idx).padStart(2, '0') === q ||
      def.id.toLowerCase().includes(q) ||
      def.name.toLowerCase().includes(q)
    );
  });

if (selected.length === 0) {
  console.error(`未匹配到任何特效：--only=${opts.only}`);
  process.exit(1);
}

const mockShell = { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: W * 2, height: H * 2 }) };
const mockHost = { innerHTML: '', appendChild() {} };
const stage = new FX.PixelStage({ shellEl: mockShell, groundHost: mockHost, skyHost: mockHost, pixelScale: opts.pixelScale });
const fbW = stage.fbW;
const fbH = stage.fbH;
const resScale = stage.resScale || 1;

// JIT 预热一轮，消除首招冷编译毛刺
{
  const warm = stage.spawn(selected[0].def, {
    caster: allies[1] || allies[0],
    primaryTarget: enemies[0],
    secondaryTargets: enemies.slice(1),
    targets: enemies,
    allies,
    enemies,
    allyCenter: allies[0],
    sideCenter: enemies[0],
    isPortrait,
  });
  for (let w = 0; w < 24; w++) {
    warm.inst.update(1 / 120);
    warm.inst.update(1 / 120);
    stage.gFrame.color.fill(0); stage.gFrame.light.fill(0);
    stage.sFrame.color.fill(0); stage.sFrame.light.fill(0);
    if (warm.inst.drawBack) { stage.gPainter.reset().place(0, 0, 1, 0); warm.inst.drawBack(stage.gPainter, w / 60); }
    if (warm.inst.draw) { stage.sPainter.reset().place(0, 0, 1, 0); warm.inst.draw(stage.sPainter, w / 60); }
  }
  stage.clear();
}

const COLS = 5;
const PAD = Math.round(4 * resScale);
const sheetW = COLS * (fbW + PAD) + PAD;
const sheetH = selected.length * (fbH + PAD) + PAD;
const sheetRgba = opts.writePng ? new Uint8Array(sheetW * sheetH * 4) : null;
if (sheetRgba) {
  for (let i = 0; i < sheetW * sheetH; i++) {
    sheetRgba[i * 4] = 8; sheetRgba[i * 4 + 1] = 10; sheetRgba[i * 4 + 2] = 11; sheetRgba[i * 4 + 3] = 255;
  }
}

function drawCross(buf, row, col, u, R, G, B) {
  const ox = PAD + col * (fbW + PAD), oy = PAD + row * (fbH + PAD);
  const cx = Math.round(u.x * resScale), cy = Math.round(u.y * resScale);
  const arm = Math.round(5 * resScale);
  for (let d = -arm; d <= arm; d++) {
    for (const [px, py] of [[cx + d, cy], [cx, cy + d]]) {
      if (px < 0 || px >= fbW || py < 0 || py >= fbH) continue;
      const di = ((oy + py) * sheetW + (ox + px)) * 4;
      buf[di] = Math.min(255, buf[di] + R);
      buf[di + 1] = Math.min(255, buf[di + 1] + G);
      buf[di + 2] = Math.min(255, buf[di + 2] + B);
    }
  }
}

function compositeCellToSheet(row, col, gData, sData, caster, primary, secs) {
  if (!sheetRgba) return;
  const ox = PAD + col * (fbW + PAD), oy = PAD + row * (fbH + PAD);
  const gridStep = Math.max(8, Math.round(12 * resScale));
  for (let y = 0; y < fbH; y++) {
    for (let x = 0; x < fbW; x++) {
      const si = (y * fbW + x) * 4;
      let r = x % gridStep === 0 || y % gridStep === 0 ? 16 : 11;
      let g = x % gridStep === 0 || y % gridStep === 0 ? 20 : 14;
      let b = x % gridStep === 0 || y % gridStep === 0 ? 18 : 13;
      const ga = gData[si + 3] / 255;
      if (ga > 0) { r = r * (1 - ga) + gData[si] * ga; g = g * (1 - ga) + gData[si + 1] * ga; b = b * (1 - ga) + gData[si + 2] * ga; }
      const sa = sData[si + 3] / 255;
      if (sa > 0) { r = r * (1 - sa) + sData[si] * sa; g = g * (1 - sa) + sData[si + 1] * sa; b = b * (1 - sa) + sData[si + 2] * sa; }
      const di = ((oy + y) * sheetW + (ox + x)) * 4;
      sheetRgba[di] = Math.min(255, r | 0);
      sheetRgba[di + 1] = Math.min(255, g | 0);
      sheetRgba[di + 2] = Math.min(255, b | 0);
      sheetRgba[di + 3] = 255;
    }
  }
  drawCross(sheetRgba, row, col, caster, 20, 75, 45);
  drawCross(sheetRgba, row, col, primary, 95, 25, 25);
  for (const su of secs) drawCross(sheetRgba, row, col, su, 65, 45, 12);
}

const report = [];
const sampleFracs = [0.14, 0.28, 0.45, 0.66, 0.86];
let hasFailure = false;

for (let row = 0; row < selected.length; row++) {
  const { def, idx } = selected[row];
  stage.clear();
  const caster = def.targetMode === 'singleAlly' ? allies[0] : allies[1] || allies[0];
  let primary, secs;
  if (def.targetMode === 'self') {
    primary = caster;
    secs = [];
  } else if (def.targetMode === 'singleAlly') {
    primary = allies[allies.length - 1];
    secs = [];
  } else if (def.targetMode === 'twoEnemies') {
    primary = enemies[0];
    secs = [enemies[enemies.length - 1]];
  } else if (def.targetMode === 'single') {
    primary = enemies[1] || enemies[0];
    secs = [];
  } else {
    // 刻意把主目标设在最上方极端单位，严检群攻是否完整覆盖全部次要目标
    primary = enemies[0];
    secs = enemies.slice(1);
  }

  const entry = stage.spawn(def, {
    caster,
    primaryTarget: primary,
    secondaryTargets: secs,
    targets: [primary, ...secs],
    allies,
    enemies,
    allyCenter: allies[0],
    sideCenter: primary,
    isPortrait,
  });

  const dur = entry.duration;
  const rawDur = def.duration || dur;
  const ok600ms = rawDur <= 0.6 && dur <= 0.6;
  if (!ok600ms) hasFailure = true;

  const dt = 1 / 60;
  const totalFrames = Math.ceil(dur / dt) + 1;
  const sampleFrames = sampleFracs.map((f) => Math.max(1, Math.min(totalFrames - 1, Math.round(f * totalFrames))));
  let sampleIdx = 0;
  let sumMs = 0, maxMs = 0, maxParticles = 0;

  for (let f = 0; f < totalFrames; f++) {
    const t0 = performance.now();
    for (let s = 0; s < 2; s++) entry.inst.update(dt / 2);
    entry.t += dt;
    stage.gFrame.color.fill(0); stage.gFrame.light.fill(0);
    stage.sFrame.color.fill(0); stage.sFrame.light.fill(0);
    if (entry.inst.drawBack) { stage.gPainter.reset().place(entry.originX, entry.originY, entry.flip, 0); entry.inst.drawBack(stage.gPainter, entry.t); }
    if (entry.inst.draw) { stage.sPainter.reset().place(entry.originX, entry.originY, entry.flip, 0); entry.inst.draw(stage.sPainter, entry.t); }
    for (const [fr, out32] of [[stage.gFrame, stage.gOut32], [stage.sFrame, stage.sOut32]]) {
      const n = fr.w * fr.h, C = fr.color, L = fr.light;
      for (let i = 0; i < n; i++) {
        const c = C[i], l = L[i] & 0xffffff;
        if (c === 0 && l === 0) { out32[i] = 0; continue; }
        let ca = c >>> 24, r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255, a = ca;
        if (l) {
          const lr = l & 255, lg = (l >>> 8) & 255, lb = (l >>> 16) & 255;
          if (a < 255) {
            const pa = a / 255, pr = r * pa + lr, pg = g * pa + lg, pb = b * pa + lb;
            const lm = Math.max(lr, lg, lb), na = Math.min(1, Math.max(pa, lm / 255));
            if (na > 0) { r = Math.min(255, pr / na); g = Math.min(255, pg / na); b = Math.min(255, pb / na); a = na * 255; }
          } else {
            r = Math.min(255, r + lr); g = Math.min(255, g + lg); b = Math.min(255, b + lb);
          }
        }
        out32[i] = (((a | 0) << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0)) >>> 0;
      }
    }
    const elapsed = performance.now() - t0;
    sumMs += elapsed;
    if (elapsed > maxMs) maxMs = elapsed;
    const pc = entry.inst.countParticles ? entry.inst.countParticles() : 0;
    if (pc > maxParticles) maxParticles = pc;

    while (sampleIdx < sampleFrames.length && f === sampleFrames[sampleIdx]) {
      compositeCellToSheet(row, sampleIdx, stage.gImg.data, stage.sImg.data, caster, primary, secs);
      sampleIdx++;
    }
  }

  report.push({
    idx,
    id: def.id,
    name: def.name,
    mode: def.targetMode,
    dur: dur.toFixed(2) + 's',
    ok600ms: ok600ms ? 'PASS' : 'FAIL',
    avgMs: (sumMs / totalFrames).toFixed(2),
    maxMs: maxMs.toFixed(2),
    maxParticles,
  });
}

console.log(`Layout: ${opts.layout} (logic ${W}x${H} -> fb ${fbW}x${fbH}, pixelScale=${opts.pixelScale}, resScale=${resScale}x, portrait=${isPortrait}) | Count: ${selected.length}`);
console.table(report);

if (opts.writePng) {
  const outPng = opts.out || path.join(os.tmpdir(), `daohua-vfx-sheet-${opts.layout}.png`);
  writePng(outPng, sheetW, sheetH, sheetRgba);
  console.log('Contact sheet saved:', outPng);
}

if (hasFailure) {
  console.error('存在超过 0.60s 硬时长红线的特效！');
  process.exit(2);
}
