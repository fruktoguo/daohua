/**
 * 道化太初 · 战斗演武画廊 V2 — PixelFX 双缓冲像素级 VFX 核心引擎
 *
 * 架构与方法论源自 pixelfx (双缓冲 color + light 像素渲染 + 120Hz 固定子步物理模拟 + 顿帧/震屏联动)：
 * - 零 Canvas2D shadowBlur / 抗锯齿路径开销，全部像素与加法辉光在紧凑 Uint32Array 上完成；
 * - 针对浏览器实时战斗场景优化：
 *   1. composite() 使用 Uint32Array 整字写入 ImageData，空白像素 O(1) 跳过；
 *   2. glow / glowLine / glowRing / disc 内置帧视口预裁剪，杜绝画布外无效循环；
 *   3. 双层舞台（groundCanvas 角色后景 + skyCanvas 角色前景）独立帧缓冲 + 空闲 0% CPU 自动休眠；
 *   4. 内置顿帧 (Hit-Stop)、像素震屏、受击染色与回弹回调，使特效与角色躯体融为一体。
 */
(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var GRAVITY = 950; // 艺术像素/秒²

  // ================= 数学与缓动 =================
  function clamp(x, a, b) {
    if (a === undefined) a = 0;
    if (b === undefined) b = 1;
    return x < a ? a : x > b ? b : x;
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function invLerp(a, b, x) {
    return b === a ? 0 : (x - a) / (b - a);
  }
  function remap(x, a0, a1, b0, b1) {
    return lerp(b0, b1, invLerp(a0, a1, x));
  }
  function fract(x) {
    return x - Math.floor(x);
  }
  function wrap(x, m) {
    return ((x % m) + m) % m;
  }
  function seg(t, t0, t1) {
    return clamp((t - t0) / (t1 - t0));
  }
  function smooth(e0, e1, x) {
    var t = seg(x, e0, e1);
    return t * t * (3 - 2 * t);
  }
  function bump(t, t0, t1) {
    return t <= t0 || t >= t1 ? 0 : Math.sin(Math.PI * seg(t, t0, t1));
  }
  function dist(x0, y0, x1, y1) {
    return Math.hypot(x1 - x0, y1 - y0);
  }

  var ease = {
    linear: function (t) { return t; },
    inQuad: function (t) { return t * t; },
    outQuad: function (t) { return 1 - (1 - t) * (1 - t); },
    inOutQuad: function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },
    inCubic: function (t) { return t * t * t; },
    outCubic: function (t) { return 1 - Math.pow(1 - t, 3); },
    inOutCubic: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    inQuart: function (t) { return t * t * t * t; },
    outQuart: function (t) { return 1 - Math.pow(1 - t, 4); },
    inExpo: function (t) { return t <= 0 ? 0 : Math.pow(2, 10 * t - 10); },
    outExpo: function (t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    inSine: function (t) { return 1 - Math.cos((t * Math.PI) / 2); },
    outSine: function (t) { return Math.sin((t * Math.PI) / 2); },
    inOutSine: function (t) { return -(Math.cos(Math.PI * t) - 1) / 2; },
    inBack: function (t, s) {
      if (s === undefined) s = 1.70158;
      return t <= 0 ? 0 : t >= 1 ? 1 : (s + 1) * t * t * t - s * t * t;
    },
    outBack: function (t, s) {
      if (s === undefined) s = 1.70158;
      return t <= 0 ? 0 : t >= 1 ? 1 : 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2);
    },
  };

  // ================= 确定性随机数与噪声 =================
  function hash() {
    var h = 0x9e3779b9;
    for (var i = 0; i < arguments.length; i++) {
      h = Math.imul(h ^ (arguments[i] | 0), 0x85ebca6b);
      h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35);
      h ^= h >>> 16;
    }
    return h >>> 0;
  }

  function rand() {
    return hash.apply(null, arguments) / 4294967296;
  }

  function Rng(seed) {
    this.s = (seed >>> 0) || 1;
  }
  Rng.prototype.next = function () {
    var t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Rng.prototype.range = function (a, b) {
    return a + (b - a) * this.next();
  };
  Rng.prototype.int = function (a, b) {
    return Math.floor(this.range(a, b + 1));
  };
  Rng.prototype.chance = function (p) {
    return this.next() < p;
  };
  Rng.prototype.sign = function () {
    return this.next() < 0.5 ? -1 : 1;
  };
  Rng.prototype.pick = function (list) {
    return list[Math.floor(this.next() * list.length)];
  };

  function rng() {
    return new Rng(hash.apply(null, arguments));
  }

  function noise(x, seed) {
    if (seed === undefined) seed = 0;
    var i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    return lerp(rand(i, seed), rand(i + 1, seed), u) * 2 - 1;
  }

  function noise2(x, y, seed) {
    if (seed === undefined) seed = 0;
    var ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    var ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    var a = rand(ix, iy, seed), b = rand(ix + 1, iy, seed);
    var c = rand(ix, iy + 1, seed), d = rand(ix + 1, iy + 1, seed);
    return lerp(lerp(a, b, ux), lerp(c, d, ux), uy) * 2 - 1;
  }

  function fbm(x, y, seed, octaves) {
    if (seed === undefined) seed = 0;
    if (octaves === undefined) octaves = 3;
    var s = 0, a = 0.5, n = 0;
    for (var o = 0; o < octaves; o++) {
      s += noise2(x, y, seed + o * 101) * a;
      n += a;
      x *= 2.03;
      y *= 2.03;
      a *= 0.5;
    }
    return s / n;
  }

  function pnoise(x, period, seed) {
    if (seed === undefined) seed = 0;
    var i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    var a = rand(wrap(i, period), seed), b = rand(wrap(i + 1, period), seed);
    return (a + (b - a) * u) * 2 - 1;
  }

  // ================= 32-bit RGBA 色彩系统（小端 ABGR，直映 ImageData） =================
  function rgb(r, g, b) {
    return ((255 << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
  }
  function red(c) { return c & 255; }
  function green(c) { return (c >>> 8) & 255; }
  function blue(c) { return (c >>> 16) & 255; }

  function hex(h) {
    if (typeof h === 'number') return h >>> 0;
    var s = h.charAt(0) === '#' ? h.slice(1) : h;
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    var v = parseInt(s.slice(0, 6), 16);
    return rgb((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }

  function mix(a, b, t) {
    t = clamp(t);
    return rgb(
      red(a) + (red(b) - red(a)) * t,
      green(a) + (green(b) - green(a)) * t,
      blue(a) + (blue(b) - blue(a)) * t
    );
  }

  function scale(c, k) {
    return rgb(
      Math.min(255, red(c) * k),
      Math.min(255, green(c) * k),
      Math.min(255, blue(c) * k)
    );
  }

  function ramp(list) {
    return list.map(hex);
  }

  function fit(r, n) {
    var arr = r.map(hex);
    if (arr.length === n) return arr;
    var out = new Array(n);
    var denom = Math.max(1, n - 1);
    for (var i = 0; i < n; i++) {
      out[i] = arr[Math.round((i * (arr.length - 1)) / denom)];
    }
    return out;
  }

  var WHITE = hex('#ffffff');
  var BLACK = hex('#000000');

  // 修仙五行与主题调色板（暗 -> 亮，严格遵循色相偏移与高对比法则）
  var PAL = {
    gold: ['#1e1206', '#4a2c08', '#86520c', '#c48412', '#f0b424', '#ffe066', '#fff6c4', '#ffffff'],
    metal: ['#1b1824', '#383044', '#6b5328', '#b88628', '#eab848', '#ffe384', '#fff6cf', '#ffffff'],
    fire: ['#1f0b10', '#4a1118', '#8c1d1c', '#cc3a1a', '#f2701f', '#ffae35', '#ffe27a', '#fff8d6'],
    explosion: ['#4a1712', '#8a1f17', '#c9281f', '#f2561d', '#ff8a2a', '#ffc23d', '#ffe26b', '#fff3a6', '#ffffff'],
    thunder: ['#0a1d24', '#12404d', '#1c6d7a', '#29a39e', '#52dfb8', '#9cf7d8', '#dcfff2', '#ffffff'],
    volt: ['#120a33', '#2a1b78', '#4630c0', '#5a62f0', '#58a6ff', '#9ed8ff', '#e4f6ff', '#ffffff'],
    ice: ['#0c1430', '#162c5c', '#1f4f94', '#2f7fcc', '#58b4ec', '#9bdcff', '#d8f4ff', '#ffffff'],
    water: ['#0a1630', '#123063', '#1b5596', '#2a7fc4', '#45a9e3', '#86d3f5', '#cdf1ff', '#ffffff'],
    heal: ['#08201a', '#0f3f2c', '#17663e', '#24924e', '#3ec466', '#7ee88a', '#c8ffc4', '#ffffff'],
    star: ['#1c1130', '#3a2266', '#693ca3', '#a662cf', '#e0a25a', '#ffd98a', '#fff5d4', '#ffffff'],
    earth: ['#120c0c', '#251917', '#3b2a24', '#553d31', '#715440', '#8f6e52', '#b8966e', '#e6d0a8'],
    magma: ['#4a1a0c', '#a8401a', '#ff8a2a', '#ffd27a', '#fff4d0'],
    void: ['#06040b', '#150c26', '#2a1150', '#461a84', '#6f2cc0', '#9d5cec', '#cfa6ff', '#f6eaff'],
  };
  PAL.lightning = PAL.thunder;

  var FIRE_RAMP = ramp(['#ffffff', '#fff3a6', '#ffe26b', '#ffc23d', '#ff8a2a', '#f2561d', '#c9281f', '#8a1f17', '#4a1712']);
  var SMOKE_RAMP = ramp(['#7b6f72', '#5d5660', '#433d48', '#2b2630', '#1a171e']);
  var HOT_SPARKS = ramp(['#fff3a6', '#ffe26b', '#ff8a2a', '#f2561d']);
  var PLASMA_SPARKS = ramp(['#ffffff', '#c8f8ff', '#7ff3ff', '#1ab8e6']);
  var SOOT = hex('#110c16');
  var SOOT2 = hex('#1c1522');

  // 4x4 有序 Bayer 抖动阈值表
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(function (v) {
    return (v + 0.5) / 16;
  });

  // 设计基准像素粒度：所有特效逻辑坐标、半径与速度均固定在 DESIGN_PIXEL_SCALE = 2 坐标系下，
  // 从而在提高分辨率（如 pixelScale = 1 使像素格面积缩至 1/4、密度提升 4 倍）时，视觉总体大小 100% 不变。
  var DESIGN_PIXEL_SCALE = 2;

  // ================= 帧缓冲与 Painter =================
  function createFrame(w, h, ox, oy, resScale) {
    w = Math.max(1, w | 0);
    h = Math.max(1, h | 0);
    return {
      w: w,
      h: h,
      ox: (ox || 0) | 0,
      oy: (oy || 0) | 0,
      resScale: resScale || 1,
      color: new Uint32Array(w * h),
      light: new Uint32Array(w * h),
    };
  }

  function clearFrame(f) {
    f.color.fill(0);
    f.light.fill(0);
    return f;
  }

  var SHADE_OUT = { c: 0, a: 1, l: 0, k: 0 };

  function Painter(frame) {
    this.frame = frame;
    this.reset();
  }

  Painter.prototype.reset = function () {
    var f = this.frame;
    this.w = f.w;
    this.h = f.h;
    this.ox = f.ox | 0;
    this.oy = f.oy | 0;
    this.resScale = f.resScale || 1;
    this.invRes = 1 / this.resScale;
    this.C = f.color;
    this.L = f.light;
    this.tx = 0;
    this.ty = 0;
    this.fx = 1;
    this.cs = 1;
    this.sn = 0;
    this.fade = 1;
    this.lightK = 1;
    this.layer = 'front';
    return this;
  };

  Painter.prototype.place = function (x, y, flip, angle) {
    this.tx = x || 0;
    this.ty = y || 0;
    this.fx = flip ? -1 : 1;
    if (angle) {
      this.cs = Math.cos(angle);
      this.sn = Math.sin(angle);
    } else {
      this.cs = 1;
      this.sn = 0;
    }
    return this;
  };

  Painter.prototype.toX = function (x, y) {
    return (this.tx + x * this.fx * this.cs - y * this.sn) * this.resScale;
  };
  Painter.prototype.toY = function (x, y) {
    return (this.ty + x * this.fx * this.sn + y * this.cs) * this.resScale;
  };
  Painter.prototype.fromX = function (sx, sy) {
    var dx = sx * this.invRes - this.tx, dy = sy * this.invRes - this.ty;
    return (dx * this.cs + dy * this.sn) * this.fx;
  };
  Painter.prototype.fromY = function (sx, sy) {
    var dx = sx * this.invRes - this.tx, dy = sy * this.invRes - this.ty;
    return -dx * this.sn + dy * this.cs;
  };
  Painter.prototype.cellX = function (x, y) {
    return Math.floor(this.toX(x, y));
  };
  Painter.prototype.cellY = function (x, y) {
    return Math.floor(this.toY(x, y));
  };

  Painter.prototype.put = function (sx, sy, c, a) {
    if (!c) return;
    if (a === undefined) a = 1;
    a *= this.fade;
    if (a < 1 && a <= BAYER[((sy & 3) << 2) | (sx & 3)]) return;
    var x = sx - this.ox, y = sy - this.oy;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.C[y * this.w + x] = c;
  };

  Painter.prototype.add = function (sx, sy, c, k) {
    if (k === undefined) k = 1;
    k *= this.fade * this.lightK;
    if (k <= 0.005) return;
    var x = sx - this.ox, y = sy - this.oy;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    var i = y * this.w + x, d = this.L[i];
    var r = (d & 255) + ((c & 255) * k);
    var g = ((d >>> 8) & 255) + (((c >>> 8) & 255) * k);
    var b = ((d >>> 16) & 255) + (((c >>> 16) & 255) * k);
    if (r > 255) r = 255;
    if (g > 255) g = 255;
    if (b > 255) b = 255;
    this.L[i] = ((255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0)) >>> 0;
  };

  Painter.prototype.blendPx = function (sx, sy, c, a) {
    a *= this.fade;
    if (!c || a <= 0.005) return;
    var x = sx - this.ox, y = sy - this.oy;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    var i = y * this.w + x, d = this.C[i];
    var da = (d >>> 24) / 255;
    var oa = a + da * (1 - a);
    if (oa <= 0) return;
    var k = a / oa, ik = 1 - k;
    var r = ((c & 255) * k + (d & 255) * ik) & 255;
    var g = (((c >>> 8) & 255) * k + ((d >>> 8) & 255) * ik) & 255;
    var b = (((c >>> 16) & 255) * k + ((d >>> 16) & 255) * ik) & 255;
    this.C[i] = ((((oa * 255) & 255) << 24) | (b << 16) | (g << 8) | r) >>> 0;
  };

  Painter.prototype.px = function (x, y, c) {
    if (!c) return;
    var sx, sy;
    if (this.sn === 0) {
      sx = Math.floor((this.tx + x * this.fx) * this.resScale);
      sy = Math.floor((this.ty + y) * this.resScale);
    } else {
      sx = this.cellX(x, y);
      sy = this.cellY(x, y);
    }
    var ix = sx - this.ox, iy = sy - this.oy;
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    if (this.fade < 1 && this.fade <= BAYER[((sy & 3) << 2) | (sx & 3)]) return;
    this.C[iy * this.w + ix] = c;
  };
  Painter.prototype.dot = function (x, y, c, a) {
    if (!c) return;
    if (a === undefined) a = 1;
    if (a <= 0) return;
    var sx, sy;
    if (this.sn === 0) {
      sx = Math.floor((this.tx + x * this.fx) * this.resScale);
      sy = Math.floor((this.ty + y) * this.resScale);
    } else {
      sx = this.cellX(x, y);
      sy = this.cellY(x, y);
    }
    var aa = a * this.fade;
    if (aa < 1 && aa <= BAYER[((sy & 3) << 2) | (sx & 3)]) return;
    var ix = sx - this.ox, iy = sy - this.oy;
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    this.C[iy * this.w + ix] = c;
  };
  Painter.prototype.blend = function (x, y, c, a) {
    if (this.sn === 0) {
      this.blendPx(Math.floor((this.tx + x * this.fx) * this.resScale), Math.floor((this.ty + y) * this.resScale), c, a);
    } else {
      this.blendPx(this.cellX(x, y), this.cellY(x, y), c, a);
    }
  };
  Painter.prototype.light = function (x, y, c, k) {
    var kv = k === undefined ? 1 : k;
    if (this.sn === 0) {
      this.add(Math.floor((this.tx + x * this.fx) * this.resScale), Math.floor((this.ty + y) * this.resScale), c, kv);
    } else {
      this.add(this.cellX(x, y), this.cellY(x, y), c, kv);
    }
  };

  Painter.prototype.each = function (x0, y0, x1, y1, fn) {
    var ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity;
    for (var k = 0; k < 4; k++) {
      var x = k & 1 ? x1 : x0, y = k & 2 ? y1 : y0;
      var sx = this.toX(x, y), sy = this.toY(x, y);
      if (sx < ax) ax = sx;
      if (sx > bx) bx = sx;
      if (sy < ay) ay = sy;
      if (sy > by) by = sy;
    }
    var sx0 = Math.max(Math.floor(ax), this.ox);
    var sx1 = Math.min(Math.ceil(bx), this.ox + this.w - 1);
    var sy0 = Math.max(Math.floor(ay), this.oy);
    var sy1 = Math.min(Math.ceil(by), this.oy + this.h - 1);
    if (sx0 > sx1 || sy0 > sy1) return;
    // 无旋转快速路径（绝大多数战场特效不旋转 Painter）
    if (this.sn === 0) {
      var tx = this.tx, ty = this.ty, fx = this.fx, invRes = this.invRes;
      for (var sy = sy0; sy <= sy1; sy++) {
        var ly = (sy + 0.5) * invRes - ty;
        for (var sx = sx0; sx <= sx1; sx++) {
          fn(((sx + 0.5) * invRes - tx) * fx, ly, sx, sy);
        }
      }
      return;
    }
    for (var sy2 = sy0; sy2 <= sy1; sy2++) {
      var cy = sy2 + 0.5;
      for (var sx2 = sx0; sx2 <= sx1; sx2++) {
        var cx = sx2 + 0.5;
        fn(this.fromX(cx, cy), this.fromY(cx, cy), sx2, sy2);
      }
    }
  };

  Painter.prototype.shade = function (x0, y0, x1, y1, fn) {
    var o = SHADE_OUT, self = this;
    this.each(x0, y0, x1, y1, function (lx, ly, sx, sy) {
      o.c = 0; o.a = 1; o.l = 0; o.k = 0;
      var c = fn(lx, ly, o) || o.c;
      if (c) self.put(sx, sy, c, o.a);
      if (o.k > 0) self.add(sx, sy, o.l || c, o.k);
    });
  };

  Painter.prototype.disc = function (cx, cy, r, c, a) {
    var fc = typeof c === 'function', fa = typeof a === 'function';
    var sr = r * this.resScale;
    if (sr < 0.5) {
      this.blend(cx, cy, fc ? c(0, 0) : c, fa ? a(0, 0) : a);
      return;
    }
    if (!fc && !fa && this.sn === 0) {
      // 超快无回调圆盘路径（体积烟雾/水雾核心热函数）
      var scx = this.toX(cx, cy), scy = this.toY(cx, cy);
      var r2 = sr * sr;
      var sy0 = Math.max(Math.floor(scy - sr), this.oy);
      var sy1 = Math.min(Math.ceil(scy + sr), this.oy + this.h - 1);
      var xMin = this.ox, xMax = this.ox + this.w - 1;
      for (var sy = sy0; sy <= sy1; sy++) {
        var dy = sy + 0.5 - scy;
        var s2 = r2 - dy * dy;
        if (s2 < 0) continue;
        var span = Math.sqrt(s2);
        var sx0 = Math.max(Math.ceil(scx - span - 0.5), xMin);
        var sx1 = Math.min(Math.floor(scx + span - 0.5), xMax);
        for (var sx = sx0; sx <= sx1; sx++) this.blendPx(sx, sy, c, a);
      }
      return;
    }
    var r2b = r * r, self = this;
    this.each(cx - r, cy - r, cx + r, cy + r, function (x, y, sx, sy) {
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > r2b) return;
      var d = Math.sqrt(d2) / r, ang = Math.atan2(dy, dx);
      self.blendPx(sx, sy, fc ? c(d, ang) : c, fa ? a(d, ang) : a);
    });
  };

  /** 高速整数扫描线实心多边形填充（支持任意凹凸多边形与 Bayer 抖动半透明） */
  Painter.prototype.poly = function (pts, c, a) {
    if (!c || !pts || pts.length < 3) return;
    if (a === undefined) a = 1;
    if (a <= 0.005) return;
    var n = pts.length, sx = new Array(n), sy = new Array(n);
    var minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < n; i++) {
      var px = this.toX(pts[i][0], pts[i][1]);
      var py = this.toY(pts[i][0], pts[i][1]);
      sx[i] = px; sy[i] = py;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    var y0 = Math.max(Math.floor(minY), this.oy);
    var y1 = Math.min(Math.ceil(maxY), this.oy + this.h - 1);
    var xMin = this.ox, xMax = this.ox + this.w - 1;
    var nodes = [];
    for (var y = y0; y <= y1; y++) {
      var fy = y + 0.5;
      nodes.length = 0;
      for (var k = 0, j = n - 1; k < n; j = k++) {
        var yi = sy[k], yj = sy[j];
        if ((yi <= fy && yj > fy) || (yj <= fy && yi > fy)) {
          nodes.push(sx[k] + ((fy - yi) / (yj - yi)) * (sx[j] - sx[k]));
        }
      }
      if (nodes.length < 2) continue;
      if (nodes.length === 2) {
        if (nodes[0] > nodes[1]) { var tmp = nodes[0]; nodes[0] = nodes[1]; nodes[1] = tmp; }
      } else {
        nodes.sort(function (u, v) { return u - v; });
      }
      for (var m = 0; m + 1 < nodes.length; m += 2) {
        var lx = Math.max(Math.ceil(nodes[m] - 0.5), xMin);
        var rx = Math.min(Math.floor(nodes[m + 1] - 0.5), xMax);
        for (var x = lx; x <= rx; x++) this.put(x, y, c, a);
      }
    }
  };

  Painter.prototype.line = function (x0, y0, x1, y1, c, a) {
    if (a === undefined) a = 1;
    var sx = this.cellX(x0, y0), sy = this.cellY(x0, y0);
    var ex = this.cellX(x1, y1), ey = this.cellY(x1, y1);
    var dx = Math.abs(ex - sx), dy = -Math.abs(ey - sy);
    var stepx = sx < ex ? 1 : -1, stepy = sy < ey ? 1 : -1;
    var n = Math.max(dx, -dy) || 1;
    var fc = typeof c === 'function', fa = typeof a === 'function';
    var err = dx + dy, i = 0;
    for (;;) {
      var u = i++ / n;
      this.put(sx, sy, fc ? c(u) : c, fa ? a(u) : a);
      if (sx === ex && sy === ey) break;
      var e2 = 2 * err;
      if (e2 >= dy) { err += dy; sx += stepx; }
      if (e2 <= dx) { err += dx; sy += stepy; }
    }
  };

  Painter.prototype.beam = function (x0, y0, x1, y1, width, c, a) {
    if (a === undefined) a = 1;
    var r = width / 2, dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1e-9;
    var fc = typeof c === 'function', fa = typeof a === 'function';
    var r2 = r * r;
    // 无旋转极速斜带解析裁剪路径：按行精确计算斜胶囊左右边界，砍掉 90% 空白包围盒扫描
    if (this.sn === 0) {
      var rs = this.resScale, invRs = this.invRes, tx = this.tx, ty = this.ty, fx = this.fx;
      var minX = Math.min(x0, x1) - r, maxX = Math.max(x0, x1) + r;
      var minY = Math.min(y0, y1) - r, maxY = Math.max(y0, y1) + r;
      var sy0 = Math.max(Math.floor((ty + minY) * rs), this.oy);
      var sy1 = Math.min(Math.ceil((ty + maxY) * rs), this.oy + this.h - 1);
      var xMinBound = this.ox, xMaxBound = this.ox + this.w - 1;
      var absDy = Math.abs(dy), invL2 = 1 / L2;
      var slopeX = absDy > 1e-3 ? dx / dy : 0;
      var halfX = absDy > 1e-3 ? r * Math.sqrt(L2) / absDy + r : 0;
      for (var sy = sy0; sy <= sy1; sy++) {
        var ly = (sy + 0.5) * invRs - ty;
        var lx0 = minX, lx1 = maxX;
        if (absDy > 1e-3) {
          var cxLine = x0 + (ly - y0) * slopeX;
          if (cxLine - halfX > lx0) lx0 = cxLine - halfX;
          if (cxLine + halfX < lx1) lx1 = cxLine + halfX;
          if (lx0 > lx1) continue;
        }
        var ax = (tx + lx0 * fx) * rs, bx = (tx + lx1 * fx) * rs;
        var sx0 = Math.max(Math.floor(ax < bx ? ax : bx), xMinBound);
        var sx1 = Math.min(Math.ceil(ax > bx ? ax : bx), xMaxBound);
        for (var sx = sx0; sx <= sx1; sx++) {
          var lx = ((sx + 0.5) * invRs - tx) * fx;
          var u = ((lx - x0) * dx + (ly - y0) * dy) * invL2;
          if (u < 0) u = 0; else if (u > 1) u = 1;
          var px = x0 + dx * u - lx, py = y0 + dy * u - ly;
          var d2 = px * px + py * py;
          if (d2 > r2) continue;
          var v = fc || fa ? Math.sqrt(d2) / r : 0;
          this.put(sx, sy, fc ? c(u, v) : c, fa ? a(u, v) : a);
        }
      }
      return;
    }
    this.shade(
      Math.min(x0, x1) - r, Math.min(y0, y1) - r,
      Math.max(x0, x1) + r, Math.max(y0, y1) + r,
      function (x, y, o) {
        var u = clamp(((x - x0) * dx + (y - y0) * dy) / L2);
        var px = x0 + dx * u - x, py = y0 + dy * u - y;
        var d2 = px * px + py * py;
        if (d2 > r2) return;
        var v = Math.sqrt(d2) / r;
        o.c = fc ? c(u, v) : c;
        o.a = fa ? a(u, v) : a;
      }
    );
  };

  Painter.prototype.circle = function (cx, cy, r, c, a) {
    if (a === undefined) a = 1;
    var fc = typeof c === 'function', fa = typeof a === 'function';
    var sr = r * this.resScale;
    if (sr < 0.6) {
      this.dot(cx, cy, fc ? c(0, 0) : c, fa ? a(0, 0) : a);
      return;
    }
    if (!fc && !fa && this.sn === 0) {
      var scx = this.toX(cx, cy), scy = this.toY(cx, cy);
      var r2 = sr * sr;
      var sy0 = Math.max(Math.floor(scy - sr), this.oy);
      var sy1 = Math.min(Math.ceil(scy + sr), this.oy + this.h - 1);
      var xMin = this.ox, xMax = this.ox + this.w - 1;
      for (var sy = sy0; sy <= sy1; sy++) {
        var dy = sy + 0.5 - scy;
        var s2 = r2 - dy * dy;
        if (s2 < 0) continue;
        var span = Math.sqrt(s2);
        var sx0 = Math.max(Math.ceil(scx - span - 0.5), xMin);
        var sx1 = Math.min(Math.floor(scx + span - 0.5), xMax);
        for (var sx = sx0; sx <= sx1; sx++) this.put(sx, sy, c, a);
      }
      return;
    }
    var r2b = r * r;
    this.shade(cx - r, cy - r, cx + r, cy + r, function (x, y, o) {
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > r2b) return;
      var d = Math.sqrt(d2) / r, ang = Math.atan2(dy, dx);
      o.c = fc ? c(d, ang) : c;
      o.a = fa ? a(d, ang) : a;
    });
  };

  Painter.prototype.ellipse = function (cx, cy, rx, ry, c, a) {
    if (rx <= 0 || ry <= 0) return;
    if (a === undefined) a = 1;
    var fc = typeof c === 'function', fa = typeof a === 'function';
    this.shade(cx - rx, cy - ry, cx + rx, cy + ry, function (x, y, o) {
      var dx = (x - cx) / rx, dy = (y - cy) / ry, d2 = dx * dx + dy * dy;
      if (d2 > 1) return;
      var d = Math.sqrt(d2), ang = Math.atan2(dy, dx);
      o.c = fc ? c(d, ang) : c;
      o.a = fa ? a(d, ang) : a;
    });
  };

  Painter.prototype.ring = function (cx, cy, r, w, c, a) {
    if (a === undefined) a = 1;
    var r0 = Math.max(0, r - w), r02 = r0 * r0, r2 = r * r;
    var fc = typeof c === 'function', fa = typeof a === 'function';
    // 无旋转极速空心环路径：跳过内圆空白区域，大圆环提速 6~10 倍
    if (this.sn === 0) {
      var rs = this.resScale, invRs = this.invRes;
      var scx = this.toX(cx, cy), scy = this.toY(cx, cy);
      var sr = r * rs, sr0 = r0 * rs, sr2 = sr * sr, sr02 = sr0 > 0 ? sr0 * sr0 : -1;
      var sy0 = Math.max(Math.floor(scy - sr), this.oy);
      var sy1 = Math.min(Math.ceil(scy + sr), this.oy + this.h - 1);
      var xMin = this.ox, xMax = this.ox + this.w - 1;
      var invSpan = 1 / (sr - sr0 || 1);
      for (var sy = sy0; sy <= sy1; sy++) {
        var dy = sy + 0.5 - scy, dy2 = dy * dy;
        if (dy2 >= sr2) continue;
        var xo = Math.sqrt(sr2 - dy2);
        var xi = dy2 < sr02 ? Math.sqrt(sr02 - dy2) : 0;
        var sx0 = Math.max(Math.floor(scx - xo), xMin);
        var sx1 = Math.min(Math.ceil(scx + xo), xMax);
        for (var sx = sx0; sx <= sx1; sx++) {
          var dx = sx + 0.5 - scx;
          if (xi > 0 && dx > -xi && dx < xi) {
            var jump = Math.floor(scx + xi) - 1;
            if (jump > sx) sx = jump;
            continue;
          }
          var d2 = dx * dx + dy2;
          if (d2 > sr2 || d2 < sr02) continue;
          if (fc || fa) {
            var v = w > 0 ? (Math.sqrt(d2) - sr0) * invSpan : 1;
            var ang = Math.atan2(dy * invRs, dx * invRs * this.fx);
            this.put(sx, sy, fc ? c(v, ang) : c, fa ? a(v, ang) : a);
          } else {
            this.put(sx, sy, c, a);
          }
        }
      }
      return;
    }
    this.shade(cx - r, cy - r, cx + r, cy + r, function (x, y, o) {
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > r2 || d2 < r02) return;
      var v = w > 0 ? (Math.sqrt(d2) - r0) / (r - r0 || 1) : 1;
      var ang = Math.atan2(dy, dx);
      o.c = fc ? c(v, ang) : c;
      o.a = fa ? a(v, ang) : a;
    });
  };

  // 极速裁剪版无 sqrt 加法径向光晕（四次平滑衰减 (1 - d²)²；高密模式下自动走低频步块写提速 4~16 倍）
  Painter.prototype.glow = function (x, y, r, c, k) {
    if (k === undefined) k = 0.5;
    var ek = k * this.fade * this.lightK;
    var sr = r * this.resScale;
    if (sr < 1 || ek <= 0.005) return;
    var cx = this.sn === 0 ? ((this.tx + x * this.fx) * this.resScale) : this.toX(x, y);
    var cy = this.sn === 0 ? ((this.ty + y) * this.resScale) : this.toY(x, y);
    var ox = this.ox, oy = this.oy, w = this.w, h = this.h;
    var x0 = Math.max(Math.floor(cx - sr), ox);
    var x1 = Math.min(Math.ceil(cx + sr), ox + w - 1);
    var y0 = Math.max(Math.floor(cy - sr), oy);
    var y1 = Math.min(Math.ceil(cy + sr), oy + h - 1);
    if (x0 > x1 || y0 > y1) return;
    var invR2 = 1 / (sr * sr), L = this.L;
    var cr = c & 255, cg = (c >>> 8) & 255, cb = (c >>> 16) & 255;
    var step = this.resScale >= 3.5 ? 4 : (this.resScale >= 1.8 ? 2 : 1);
    if (step === 1) {
      for (var sy = y0; sy <= y1; sy++) {
        var dy = sy + 0.5 - cy;
        var dy2 = dy * dy * invR2;
        if (dy2 >= 1) continue;
        var row = (sy - oy) * w - ox;
        for (var sx = x0; sx <= x1; sx++) {
          var dx = sx + 0.5 - cx;
          var d2 = dx * dx * invR2 + dy2;
          if (d2 >= 1) continue;
          var f = 1 - d2;
          var fk = f * f * ek;
          if (fk <= 0.005) continue;
          var idx = row + sx;
          var dst = L[idx];
          var nr = (dst & 255) + cr * fk;
          var ng = ((dst >>> 8) & 255) + cg * fk;
          var nb = ((dst >>> 16) & 255) + cb * fk;
          if (nr > 255) nr = 255;
          if (ng > 255) ng = 255;
          if (nb > 255) nb = 255;
          L[idx] = ((255 << 24) | ((nb | 0) << 16) | ((ng | 0) << 8) | (nr | 0)) >>> 0;
        }
      }
      return;
    }
    // 高密模式（2x/4x）：柔光晕本身低频，按 step×step 块合并计算并批量加法叠加，省 75%~93% 光晕算力
    var halfStep = step * 0.5;
    for (var by = y0; by <= y1; by += step) {
      var bdy = by + halfStep - cy;
      var bdy2 = bdy * bdy * invR2;
      if (bdy2 >= 1) continue;
      var ey = Math.min(by + step - 1, y1);
      for (var bx = x0; bx <= x1; bx += step) {
        var bdx = bx + halfStep - cx;
        var bd2 = bdx * bdx * invR2 + bdy2;
        if (bd2 >= 1) continue;
        var bf = 1 - bd2;
        var bfk = bf * bf * ek;
        if (bfk <= 0.005) continue;
        var ar = (cr * bfk) | 0, ag = (cg * bfk) | 0, ab = (cb * bfk) | 0;
        if ((ar | ag | ab) === 0) continue;
        var ex = Math.min(bx + step - 1, x1);
        for (var py = by; py <= ey; py++) {
          var prow = (py - oy) * w - ox;
          for (var px = bx; px <= ex; px++) {
            var pidx = prow + px;
            var pdst = L[pidx];
            var pnr = (pdst & 255) + ar;
            var png = ((pdst >>> 8) & 255) + ag;
            var pnb = ((pdst >>> 16) & 255) + ab;
            if (pnr > 255) pnr = 255;
            if (png > 255) png = 255;
            if (pnb > 255) pnb = 255;
            L[pidx] = ((255 << 24) | (pnb << 16) | (png << 8) | pnr) >>> 0;
          }
        }
      }
    }
  };

  Painter.prototype.glowLine = function (x0, y0, x1, y1, r, c, k) {
    if (k === undefined) k = 0.5;
    var ek = k * this.fade * this.lightK;
    var sr = r * this.resScale;
    if (sr < 1 || ek <= 0.005) return;
    var ax = this.toX(x0, y0), ay = this.toY(x0, y0);
    var bx = this.toX(x1, y1), by = this.toY(x1, y1);
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
    var ox = this.ox, oy = this.oy, w = this.w;
    var X0 = Math.max(Math.floor(Math.min(ax, bx) - sr), ox);
    var X1 = Math.min(Math.ceil(Math.max(ax, bx) + sr), ox + w - 1);
    var Y0 = Math.max(Math.floor(Math.min(ay, by) - sr), oy);
    var Y1 = Math.min(Math.ceil(Math.max(ay, by) + sr), oy + this.h - 1);
    if (X0 > X1 || Y0 > Y1) return;
    var invR2 = 1 / (sr * sr), invL2 = 1 / L2, L = this.L;
    var cr = c & 255, cg = (c >>> 8) & 255, cb = (c >>> 16) & 255;
    var step = this.resScale >= 3.5 ? 4 : (this.resScale >= 1.8 ? 2 : 1);
    var halfStep = step * 0.5;
    for (var sy = Y0; sy <= Y1; sy += step) {
      var py = sy + halfStep;
      var ey = Math.min(sy + step - 1, Y1);
      for (var sx = X0; sx <= X1; sx += step) {
        var px = sx + halfStep;
        var u = ((px - ax) * dx + (py - ay) * dy) * invL2;
        if (u < 0) u = 0; else if (u > 1) u = 1;
        var ex = ax + dx * u - px, ey2 = ay + dy * u - py;
        var d2 = (ex * ex + ey2 * ey2) * invR2;
        if (d2 >= 1) continue;
        var f = 1 - d2;
        var fk = f * f * ek;
        if (fk <= 0.005) continue;
        var ar = (cr * fk) | 0, ag = (cg * fk) | 0, ab = (cb * fk) | 0;
        if ((ar | ag | ab) === 0) continue;
        var maxX = Math.min(sx + step - 1, X1);
        for (var qy = sy; qy <= ey; qy++) {
          var qrow = (qy - oy) * w - ox;
          for (var qx = sx; qx <= maxX; qx++) {
            var qidx = qrow + qx;
            var qdst = L[qidx];
            var qnr = (qdst & 255) + ar;
            var qng = ((qdst >>> 8) & 255) + ag;
            var qnb = ((qdst >>> 16) & 255) + ab;
            if (qnr > 255) qnr = 255;
            if (qng > 255) qng = 255;
            if (qnb > 255) qnb = 255;
            L[qidx] = ((255 << 24) | (qnb << 16) | (qng << 8) | qnr) >>> 0;
          }
        }
      }
    }
  };

  // ================= 高速透明双缓冲合成器（Uint32Array 整字写入） =================
  function compositeToBuffer(frame, out32, lightK) {
    if (lightK === undefined) lightK = 1;
    var n = frame.w * frame.h;
    var C = frame.color, L = frame.light;
    for (var i = 0; i < n; i++) {
      var c = C[i];
      var l = L[i] & 0xffffff;
      if ((c | l) === 0) {
        out32[i] = 0;
        continue;
      }
      if (l === 0) {
        out32[i] = c;
        continue;
      }
      var ca = c >>> 24;
      var r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255, a = ca;
      var lr = (l & 255) * lightK;
      var lg = ((l >>> 8) & 255) * lightK;
      var lb = ((l >>> 16) & 255) * lightK;
      if (a < 255) {
        var pa = a / 255;
        var pr = r * pa + lr;
        var pg = g * pa + lg;
        var pb = b * pa + lb;
        var lm = lr > lg ? (lr > lb ? lr : lb) : (lg > lb ? lg : lb);
        var na = pa > lm / 255 ? pa : lm / 255;
        if (na > 1) na = 1;
        if (na > 0) {
          var invNa = 1 / na;
          r = pr * invNa;
          g = pg * invNa;
          b = pb * invNa;
          if (r > 255) r = 255;
          if (g > 255) g = 255;
          if (b > 255) b = 255;
          a = na * 255;
        }
      } else {
        r += lr; g += lg; b += lb;
        if (r > 255) r = 255;
        if (g > 255) g = 255;
        if (b > 255) b = 255;
      }
      out32[i] = (((a | 0) << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0)) >>> 0;
    }
  }

  // ================= 物理粒子、刚体碎屑、动态点光源、持续小火簇 =================
  var P = {
    SPARK: 0, MOTE: 1, STREAK: 2, FLAKE: 3, VAPOUR: 4,
    DUST: 5, STAR: 6, EMBER: 7, SMOKE: 8, FIRE: 9, BRAND: 10, GRIT: 11,
  };
  var PF = { SMOKES: 1, BIG: 2, BACK: 4 };
  var CROSS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

  function isSoftKind(k) {
    return k === P.VAPOUR || k === P.DUST || k === P.SMOKE;
  }
  function rampAt(r, t) {
    return r[Math.min(r.length - 1, Math.max(0, Math.floor(t * r.length)))];
  }

  function sparkle(p, x, y, arm, c, tip, k) {
    if (tip === undefined) tip = c;
    if (k === undefined) k = 0.6;
    var rs = p.resScale || 1;
    var n = Math.round(arm * rs);
    if (n < 1) return;
    var cx = Math.floor(p.toX(x, y)), cy = Math.floor(p.toY(x, y));
    for (var d = 1; d <= n; d++) {
      var cc = d > n * 0.6 ? tip : c;
      for (var i = 0; i < 4; i++) p.put(cx + CROSS[i][0] * d, cy + CROSS[i][1] * d, cc, 1);
    }
    var diag1 = Math.max(1, Math.round(rs));
    if (arm >= 2.5) {
      for (var dd = 1; dd <= diag1; dd++) {
        for (var j = 0; j < 4; j++) p.put(cx + DIAG[j][0] * dd, cy + DIAG[j][1] * dd, c, 1);
      }
    }
    if (arm >= 5.5) {
      var diag2 = Math.max(2, Math.round(2 * rs));
      for (var d2 = diag1 + 1; d2 <= diag2; d2++) {
        for (var m = 0; m < 4; m++) p.put(cx + DIAG[m][0] * d2, cy + DIAG[m][1] * d2, tip, 1);
      }
    }
    p.put(cx, cy, WHITE, 1);
    p.glow(x, y, 4 + arm * 2, c, k);
  }

  function flare(p, x, y, L, k, rampCols) {
    if (L < 1) return;
    var R = rampCols.map(hex), n = R.length;
    var step = 0.5 * (p.invRes || 1);
    for (var i = 0; i < 8; i++) {
      var an = (i * Math.PI) / 4;
      var len = i % 4 === 0 ? L : i % 2 === 0 ? L * 0.6 : L * 0.3;
      var ca = Math.cos(an), sa = Math.sin(an);
      for (var d = 0; d <= len; d += step) {
        var u = d / len;
        p.dot(
          x + ca * d,
          y + sa * d,
          u < 0.35 ? WHITE : u < 0.7 ? R[n - 2] : R[n - 3],
          u < 0.6 ? 1 : k * 1.5 * (1 - u) + 0.2
        );
      }
    }
  }

  function band(p, cx, cy, r, sy, th, k, rampCols, keep, hot) {
    if (r <= 0 || k <= 0) return;
    if (!keep) keep = function () { return true; };
    var R = rampCols.map(hex), n = R.length;
    var rs = p.resScale || 1;
    var m = Math.ceil(r * TAU * 1.2 * rs);
    var oStep = 0.5 / rs;
    for (var j = 0; j < m; j++) {
      var ang = (j / m) * TAU, ca = Math.cos(ang), sa = Math.sin(ang);
      if (!keep(ang)) continue;
      for (var o = th; o >= 0; o -= oStep) {
        var u = o / Math.max(0.001, th);
        var c = u < 0.15 ? (hot ? WHITE : R[n - 1]) : u < 0.4 ? R[n - 2] : u < 0.7 ? R[n - 3] : R[Math.max(0, n - 4)];
        p.dot(cx + ca * (r - o), cy + sa * (r - o) * sy, c, k * (u < 0.4 ? 1.2 : 1.15 - u));
      }
    }
  }

  function crystal(p, x, base, h, w, lean, rampCols, opts) {
    if (h < 1.5) return;
    opts = opts || {};
    var R = rampCols.map(hex), n = R.length;
    var C = function (idx) { return R[Math.max(0, n - 1 - idx)]; };
    var a = opts.a !== undefined ? opts.a : 1;
    var top = base - h, ridge0 = x - w * 0.14;
    var glint = opts.glint !== undefined ? opts.glint : -1;
    var invRs = p.invRes || 1;
    function inside(lx, ly) {
      var u = (base - ly) / h;
      return u >= 0 && u <= 1 && Math.abs(lx - (x + lean * u)) <= (w / 2) * (1 - u) + 0.35;
    }
    var px0 = x - w / 2 - Math.abs(lean) - 2;
    var px1 = x + w / 2 + Math.abs(lean) + 2;
    p.shade(px0, top - 1.5, px1, base + 1, function (fx, fy, out) {
      if (!inside(fx, fy)) {
        if (inside(fx - invRs, fy) || inside(fx + invRs, fy) || inside(fx, fy + invRs) || (inside(fx, fy - invRs) && fy < base - invRs)) {
          out.c = R[0]; out.a = a;
        }
        return;
      }
      if (opts.white) { out.c = WHITE; out.a = a; return; }
      var u = (base - fy) / h;
      var rx = ridge0 + (x + lean - ridge0) * u;
      var c = x + lean * u, hw = (w / 2) * (1 - u) + 0.35;
      var col;
      if (u > 0.9) col = WHITE;
      else if (Math.abs(fx - rx) < 0.55) col = C(1);
      else if (fx < rx) {
        col = fx - (c - hw) < 1 ? C(1) : (fx - (c - hw)) / Math.max(1, rx - (c - hw)) > 0.55 ? C(2) : C(3);
      } else {
        col = c + hw - fx < 1.2 ? C(Math.min(n - 2, 6)) : (fx - rx) / Math.max(1, c + hw - rx) > 0.5 ? C(5) : C(4);
      }
      if (glint >= 0 && fx <= rx + 0.6) {
        var g = Math.abs(u - glint);
        if (g < 0.05) col = WHITE;
        else if (g < 0.1) col = C(1);
      }
      out.c = col; out.a = a;
    });
  }

  function Particles(opts) {
    opts = opts || {};
    this.R = opts.rng || new Rng(opts.seed || 1);
    this.list = [];
    this.t = 0;
    this.ground = opts.ground || function () { return Infinity; };
    this.sparks = (opts.sparks || HOT_SPARKS).map(hex);
    this.haze = opts.haze === undefined ? null : hex(opts.haze);
    this.onLand = opts.onLand || null;
  }

  Particles.prototype.spawn = function (k, x, y, vx, vy, life, col, size, delay, flag) {
    this.list.push({
      k: k, x: x, y: y, vx: vx, vy: vy,
      life: life, max: life,
      col: col === 0 ? 0 : (col === undefined ? WHITE : hex(col)),
      size: size === undefined ? 1 : size,
      seed: this.R.next() * 100,
      delay: delay || 0,
      flag: flag || 0,
    });
  };

  Particles.prototype.update = function (dt) {
    this.t += dt;
    var R = this.R, t = this.t, list = this.list;
    for (var i = list.length - 1; i >= 0; i--) {
      var p = list[i];
      if (p.delay > 0) { p.delay -= dt; continue; }
      if ((p.life -= dt) <= 0) {
        if (p.k === P.FIRE && (p.flag & PF.SMOKES)) {
          var big = p.flag & PF.BIG;
          this.spawn(
            P.SMOKE, p.x, p.y, p.vx * 0.6, p.vy * 0.6 - 6,
            big ? R.range(1.1, 1.9) : R.range(0.7, 1.25),
            0, p.size * (big ? 0.85 : 0.7), 0, big ? PF.BIG : 0
          );
        }
        list.splice(i, 1);
        continue;
      }
      var g, ny;
      switch (p.k) {
        case P.FIRE:
          p.vy -= 95 * dt;
          p.vx += Math.sin(t * 17 + p.seed) * 30 * dt;
          p.vx -= p.vx * 5 * dt;
          p.vy -= p.vy * 3.2 * dt;
          break;
        case P.GRIT:
          p.vy += GRAVITY * dt;
          p.vx -= p.vx * 0.8 * dt;
          g = this.ground(p.x);
          ny = p.y + p.vy * dt;
          p.x += p.vx * dt;
          if (p.vy > 0 && p.y <= g && ny >= g) {
            p.y = g - 0.25;
            if (p.vy > 130 && R.chance(0.4)) {
              p.vy = -p.vy * 0.25;
              p.vx = p.vx * 0.5 + R.range(-10, 10);
            } else {
              p.vx = 0; p.vy = 0; p.life = Math.min(p.life, 0.5);
            }
          } else {
            p.y = ny;
          }
          continue;
        case P.BRAND:
          p.vy += GRAVITY * 0.8 * dt;
          p.vx -= p.vx * 0.9 * dt;
          if (R.chance(0.9 * Math.min(1, dt * 60))) {
            this.spawn(
              P.FIRE, p.x, p.y, p.vx * 0.1 + R.range(-7, 7), p.vy * 0.1 - 10,
              R.range(0.16, 0.32), 0, R.range(0.9, 1.7) * (0.5 + (p.life / p.max) * 0.6),
              0, R.chance(0.4) ? PF.SMOKES : 0
            );
          }
          g = this.ground(p.x);
          ny = p.y + p.vy * dt;
          p.x += p.vx * dt;
          if (p.vy > 0 && p.y <= g && ny >= g) {
            if (this.onLand) this.onLand(p.x, g);
            list.splice(i, 1);
          } else {
            p.y = ny;
          }
          continue;
        case P.SPARK:
          p.vy += GRAVITY * 0.45 * dt;
          p.vx -= p.vx * 2.2 * dt;
          p.vy -= p.vy * 2.2 * dt;
          g = this.ground(p.x);
          ny = p.y + p.vy * dt;
          p.x += p.vx * dt;
          if (p.vy > 0 && p.y <= g && ny >= g) {
            p.vy = -p.vy * 0.45;
            p.vx *= 0.7;
            p.y = g - 0.25;
          } else {
            p.y = ny;
          }
          continue;
        case P.STREAK:
          p.vx += p.vx * 3 * dt;
          p.vy += p.vy * 3 * dt;
          break;
        case P.FLAKE:
          p.vx -= p.vx * 2.2 * dt;
          p.vy -= p.vy * 2.2 * dt - 35 * dt;
          p.x += Math.sin(this.t * 2.5 + p.seed) * 7 * dt;
          break;
        case P.EMBER:
          p.vy += (-30 + Math.sin(t * 3 + p.seed) * 20) * dt;
          p.vx += Math.cos(t * 2.3 + p.seed) * 45 * dt;
          p.vx -= p.vx * 1.6 * dt;
          p.vy -= p.vy * 1.6 * dt;
          break;
        case P.SMOKE:
          var bigS = p.flag & PF.BIG;
          p.vy -= (bigS ? 23 : 16) * dt;
          p.vx += Math.sin(t * 1.3 + p.seed) * 8 * dt;
          p.vx -= p.vx * 1.6 * dt;
          p.vy -= p.vy * 1.2 * dt;
          break;
        case P.MOTE:
          p.vx -= p.vx * 0.6 * dt;
          p.vy -= p.vy * 0.6 * dt;
          break;
        default:
          var drag = isSoftKind(p.k) ? 4 : 1.6;
          p.vx -= p.vx * drag * dt;
          p.vy -= p.vy * drag * dt + 5 * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  };

  Particles.prototype.draw = function (p, layer) {
    var list = this.list, S = this.sparks;
    for (var i = 0; i < list.length; i++) {
      var q = list[i];
      if (q.delay > 0) continue;
      if (layer && ((isSoftKind(q.k) || (q.flag & PF.BACK)) ? 'back' : 'front') !== layer) continue;
      var k = q.life / q.max, x = q.x, y = q.y;
      var sp = Math.hypot(q.vx, q.vy) || 1, ux = q.vx / sp, uy = q.vy / sp;
      switch (q.k) {
        case P.SPARK: {
          var head = k > 0.6 ? S[0] : k > 0.3 ? S[1] : S[2];
          var len = Math.min(9, 1 + sp * 0.022);
          p.line(x - ux * len, y - uy * len, x - ux * len * 0.4, y - uy * len * 0.4, k > 0.5 ? head : S[S.length - 1]);
          p.line(x - ux * len * 0.45, y - uy * len * 0.45, x, y, head);
          p.glow(x, y, 3, head, 0.45 * k);
          break;
        }
        case P.MOTE: {
          var mlen = Math.min(16, 0.5 + sp * 0.026) * q.size;
          var ma = k < 0.35 ? k / 0.35 : 1;
          p.line(x - ux * mlen, y - uy * mlen, x - ux * mlen * 0.35, y - uy * mlen * 0.35, scale(q.col, 0.55), ma);
          p.line(x - ux * mlen * 0.4, y - uy * mlen * 0.4, x, y, q.col, ma);
          p.glow(x, y, 2.5 + q.size, q.col, 0.4 * k);
          break;
        }
        case P.STREAK: {
          var sl = clamp(sp / 30, 1, 7);
          var sStep = 0.5 * (p.invRes || 1);
          for (var sd = sl; sd >= 0; sd -= sStep) {
            p.dot(x - ux * sd, y - uy * sd, sd < 1 ? WHITE : sd < sl * 0.5 ? q.col : scale(q.col, 0.6), sd < sl * 0.5 ? 1 : 1.2 - sd / sl);
          }
          p.glow(x, y, 4, q.col, 0.4);
          break;
        }
        case P.FLAKE: {
          var fa = Math.min(1, k * 3);
          var fOff = p.invRes || 1;
          p.dot(x, y, q.col, fa);
          if (q.size > 1.3) {
            for (var fi = 0; fi < 4; fi++) p.dot(x + CROSS[fi][0] * fOff, y + CROSS[fi][1] * fOff, scale(q.col, 0.8), fa * 0.8);
          }
          break;
        }
        case P.VAPOUR: {
          var vr = q.size * (0.6 + (1 - k) * 0.9);
          p.disc(x, y, vr, q.col, Math.pow(k, 1.3) * 0.45);
          if (this.haze) p.glow(x, y, vr * 1.8, this.haze, 0.16 * k);
          break;
        }
        case P.DUST:
          p.disc(x, y, q.size * (0.6 + (1 - k) * 0.9), q.col, Math.pow(k, 1.3) * 0.7);
          break;
        case P.SMOKE: {
          var age = 1 - k, big = q.flag & PF.BIG;
          var sr = q.size * (0.65 + Math.min(1, age * 2.5) * 0.45 + age * (big ? 0.5 : 0.4));
          var sa = Math.min(1, age * 12) * Math.min(1, k * 2.4) * (big ? 0.7 : 0.58);
          var sc = q.col ? mix(q.col, rampAt(SMOKE_RAMP, age), age) : rampAt(SMOKE_RAMP, age * 1.05);
          p.disc(x, y, sr, sc, sa * 0.45);
          p.disc(x + sr * 0.05, y + sr * 0.06, sr * 0.74, sc, sa * 0.62);
          if (age < 0.5) p.disc(x - sr * 0.22, y - sr * 0.3, sr * 0.5, mix(sc, WHITE, 0.12), sa * 0.4 * (1 - age * 2));
          break;
        }
        case P.FIRE: {
          var fage = 1 - k, fheat = Math.min(0.999, Math.pow(fage, 0.62) + (q.seed % 1) * 0.1);
          var F = FIRE_RAMP, fn = F.length;
          var fidx = Math.min(fn - 2, Math.floor(fheat * (fn - 1)));
          var fr = q.size * (0.55 + 0.45 * Math.min(1, fage * 7)) * (1 - fage * 0.55), fc = F[fidx];
          if (fidx >= fn - 2) {
            p.disc(x, y, fr, fc, Math.min(1, k * 3) * 0.85);
          } else {
            p.circle(x, y, fr, F[Math.min(fn - 1, fidx + 2)]);
            p.circle(x - fr * 0.16, y - fr * 0.22, fr * 0.78, fc);
            if (fr > 1.6) p.circle(x, y - fr * 0.9, fr * 0.42, fc);
            if (fidx <= 3 && fr > 1.8) p.circle(x - fr * 0.28, y - fr * 0.34, fr * 0.36, F[Math.max(0, fidx - 1)]);
            if (fidx < 6) p.glow(x, y, fr * 2.4 + 2, fc, 0.18 * k);
          }
          break;
        }
        case P.BRAND:
          p.circle(x, y, 1.6, HOT_SPARKS[3]);
          p.px(x, y, Math.sin(this.t * 40 + q.seed) > 0 ? HOT_SPARKS[0] : HOT_SPARKS[1]);
          p.px(x + 1, y, HOT_SPARKS[1]);
          p.glow(x, y, 7, HOT_SPARKS[2], 0.45);
          break;
        case P.GRIT:
          if (k > 0.25 || k * 4 > 0.5) {
            if (q.size >= 1.8) {
              p.circle(x, y, q.size * 0.46, q.col, 1);
              p.dot(x - 0.3, y - 0.3, scale(q.col, 1.15), 1);
            } else {
              p.px(x, y, q.col);
            }
          }
          break;
        case P.EMBER: {
          var ec = k > 0.6 ? S[0] : k > 0.3 ? S[1] : S[2];
          if (k < 0.25 && Math.sin(this.t * 40 + q.seed) < 0) break;
          var eOff = p.invRes || 1;
          p.px(x, y, ec);
          if (q.size > 1.5) p.px(x, y + eOff, S[S.length - 1]);
          p.glow(x, y, 3 + q.size, ec, 0.35 * k);
          break;
        }
        default: {
          var tw = 0.6 + 0.4 * Math.sin(this.t * (8 + (q.seed % 5)) + q.seed);
          if (q.size < 1) {
            if (tw * k > 0.25) p.px(x, y, tw > 0.8 ? WHITE : q.col);
            p.glow(x, y, 3, q.col, 0.4 * k * tw);
          } else {
            sparkle(p, x, y, q.size * tw * Math.min(1, k * 3), q.col, scale(q.col, 0.75), 0.5 * k * tw);
          }
        }
      }
    }
  };

  function Blazes(ps) {
    this.ps = ps;
    this.list = [];
  }
  Blazes.prototype.add = function (x, y, life, power) {
    this.list.push({ x: x, y: y, life: life, max: life, acc: this.ps.R.next(), power: power });
  };
  Blazes.prototype.update = function (dt) {
    var ps = this.ps, R = ps.R;
    for (var i = this.list.length - 1; i >= 0; i--) {
      var b = this.list[i];
      if ((b.life -= dt) <= 0) { this.list.splice(i, 1); continue; }
      var k = b.life / b.max, intensity = b.power * (k > 0.7 ? 1 : 0.35 + (k / 0.7) * 0.65);
      for (b.acc += dt * (6 + 16 * intensity); b.acc > 1; b.acc--) {
        var s = R.range(1.2, 2.8) * intensity;
        ps.spawn(P.FIRE, b.x + R.range(-1.5, 1.5), b.y - s * 0.6, R.range(-6, 6), R.range(-30, -12), R.range(0.28, 0.6), 0, s, 0, PF.BACK | (R.chance(0.3) ? PF.SMOKES : 0));
        if (R.chance(0.06)) ps.spawn(P.EMBER, b.x, b.y - 1.5, R.range(-15, 15), R.range(-45, -15), R.range(0.6, 1.4), HOT_SPARKS[2], 1, 0, PF.BACK);
      }
    }
  };
  Blazes.prototype.drawBack = function (p) {
    for (var i = 0; i < this.list.length; i++) {
      var b = this.list[i], k = b.life / b.max;
      p.px(b.x, b.y, k > 0.4 ? (Math.sin(b.life * 31 + b.x) > 0 ? HOT_SPARKS[1] : HOT_SPARKS[2]) : HOT_SPARKS[3]);
      p.glow(b.x, b.y, 6 + 5 * k * b.power, HOT_SPARKS[2], 0.3 * k * b.power);
    }
  };

  var B = { SHARD: 0, CHUNK: 1, DRIP: 2 };
  function Bits(opts) {
    opts = opts || {};
    this.list = [];
    this.ground = opts.ground || function () { return Infinity; };
  }
  Bits.prototype.add = function (b) {
    var life = b.life !== undefined ? b.life : 1;
    this.list.push(Object.assign({
      kind: B.SHARD, vx: 0, vy: 0, a: 0, va: 0, s: 1, c: WHITE, g: 1, drag: 0, bounce: 0, rest: false,
    }, b, { life: life, max: life }));
  };
  Bits.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      var b = this.list[i];
      if ((b.life -= dt) <= 0) { this.list.splice(i, 1); continue; }
      if (b.rest) continue;
      b.vy += GRAVITY * b.g * dt;
      b.vx -= b.vx * b.drag * dt;
      b.vy -= b.vy * b.drag * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.a += b.va * dt;
      var floor = this.ground(b.x), sp = b.vy;
      if (b.g <= 0 || b.y < floor || sp <= 0) continue;
      b.y = floor - 0.01;
      if (b.kind === B.DRIP) b.life = 0;
      else if (b.bounce > 0 && sp > 70) { b.vy = -sp * b.bounce; b.vx *= 0.7; b.va *= 0.6; }
      else { b.rest = true; b.vx = 0; b.vy = 0; }
    }
  };
  Bits.prototype.draw = function (p) {
    var defRamp = ramp(['#1c2030', '#3a4a66', '#6e86a8', '#a8c0dc', '#e8f2ff']);
    var invRs = p.invRes || 1;
    for (var i = 0; i < this.list.length; i++) {
      var b = this.list[i], a = Math.min(1, b.life / 0.4), ca = Math.cos(b.a), sa = Math.sin(b.a);
      if (b.kind === B.SHARD) {
        var step = 0.5 * invRs;
        for (var d = -b.s / 2; d <= b.s / 2; d += step) {
          p.dot(b.x + ca * d, b.y + sa * d, d > b.s / 2 - 0.6 ? WHITE : hex(b.c), a);
        }
      } else if (b.kind === B.DRIP) {
        p.dot(b.x, b.y, hex(b.c), a);
        p.dot(b.x, b.y - invRs, hex(b.c), a * 0.5);
      } else {
        var R = b.ramp ? b.ramp.map(hex) : defRamp, n = R.length;
        var r = Math.ceil(b.s) + 1.2, bx = b.x, by = b.y, bs = b.s;
        p.shade(bx - r, by - r, bx + r, by + r, function (lx, ly, out) {
          var dx = lx - bx, dy = ly - by;
          var u = dx * ca + dy * sa;
          var v = -dx * sa + dy * ca;
          var dd = Math.abs(u) / bs + Math.abs(v) / (bs * 0.62);
          if (dd > 1.3) return;
          out.c = dd > 1 ? R[0] : v < 0 ? (u < 0 ? R[n - 1] : R[n - 2]) : u < 0 ? R[n - 3] : R[Math.max(1, n - 4)];
          out.a = a;
        });
      }
    }
  };

  function Lights() {
    this.list = [];
  }
  Lights.prototype.add = function (x, y, r, color, k, life) {
    this.list.push({ x: x, y: y, r: r, color: hex(color), k: k, life: life, max: life });
  };
  Lights.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      if ((this.list[i].life -= dt) <= 0) this.list.splice(i, 1);
    }
  };
  Lights.prototype.draw = function (p) {
    for (var i = 0; i < this.list.length; i++) {
      var l = this.list[i], k = l.life / l.max;
      p.glow(l.x, l.y, l.r * (0.55 + 0.45 * k), l.color, l.k * k * k);
    }
  };

  // ================= 共享专业视觉原语（雷电、火焰、水流、岩石、虚空） =================
  // ---- 雷电墨线网格（物理像素级超采样光栅化，4× 高密零空洞） ----
  var LN_N = 2048, LN_OFF = 256, LN_GRID = new Uint8Array(LN_N * LN_N), LN_HIT = [];
  function lnMark(sx, sy, lvl) {
    var X = Math.floor(sx) + LN_OFF, Y = Math.floor(sy) + LN_OFF;
    if (X < 0 || Y < 0 || X >= LN_N || Y >= LN_N) return;
    var i = Y * LN_N + X, v = LN_GRID[i];
    if (!v) LN_HIT.push(i);
    if (lvl > v) LN_GRID[i] = lvl;
  }
  function lnStamp(sx, sy, sr, lvl) {
    if (sr <= 0.5) { lnMark(Math.round(sx), Math.round(sy), lvl); return; }
    var r2 = sr * sr;
    for (var py = Math.floor(sy - sr); py <= Math.ceil(sy + sr); py++) {
      var dy = py + 0.5 - sy;
      for (var px = Math.floor(sx - sr); px <= Math.ceil(sx + sr); px++) {
        var dx = px + 0.5 - sx;
        if (dx * dx + dy * dy <= r2) lnMark(px, py, lvl);
      }
    }
  }
  function lnFlush(p, cols, alphas) {
    for (var idx = 0; idx < LN_HIT.length; idx++) {
      var i = LN_HIT[idx], v = LN_GRID[i];
      LN_GRID[i] = 0;
      var sx = (i % LN_N) - LN_OFF, sy = ((i / LN_N) | 0) - LN_OFF;
      var a = alphas ? alphas[v - 1] : 1;
      if (a > 0) p.put(sx, sy, cols[v - 1], a);
    }
    LN_HIT.length = 0;
  }
  function lnWalkScreen(p, pts, fn) {
    for (var i = 0; i < pts.length - 1; i++) {
      var ax = p.toX(pts[i][0], pts[i][1]), ay = p.toY(pts[i][0], pts[i][1]);
      var bx = p.toX(pts[i + 1][0], pts[i + 1][1]), by = p.toY(pts[i + 1][0], pts[i + 1][1]);
      var l = Math.max(1, Math.hypot(bx - ax, by - ay));
      for (var d = 0; d <= l; d += 0.5) fn(ax + ((bx - ax) * d) / l, ay + ((by - ay) * d) / l, i);
    }
  }

  function zigzag(R, x0, y0, x1, y1, jag, forksProb, w, depth) {
    if (jag === undefined) jag = 0.32;
    if (forksProb === undefined) forksProb = 0.35;
    if (w === undefined) w = 1;
    if (depth === undefined) depth = 0;
    var out = { paths: [] }, L = Math.hypot(x1 - x0, y1 - y0);
    var pts = [[x0, y0], [x1, y1]], off = L * jag;
    while (pts.length < 2 + L / 3) {
      var nxt = [pts[0]];
      for (var i = 0; i < pts.length - 1; i++) {
        var ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
        var l = Math.hypot(bx - ax, by - ay) || 1, o = R.range(-off, off);
        nxt.push([(ax + bx) / 2 + (-(by - ay) / l) * o, (ay + by) / 2 + ((bx - ax) / l) * o], [bx, by]);
      }
      pts = nxt;
      off *= 0.52;
    }
    out.paths.push({ pts: pts, w: w });
    if (depth < 2) {
      for (var j = 2; j < pts.length - 3; j++) {
        if (R.chance(forksProb / (1 + depth) / Math.max(4, pts.length / 6))) {
          var px0 = pts[j][0], py0 = pts[j][1];
          var j2 = Math.min(pts.length - 1, j + 3);
          var px1 = pts[j2][0], py1 = pts[j2][1];
          var a = Math.atan2(py1 - py0, px1 - px0) + R.sign() * R.range(0.35, 0.9);
          var fl = (L - (j / pts.length) * L) * R.range(0.25, 0.55);
          var sub = zigzag(R, px0, py0, px0 + Math.cos(a) * fl, py0 + Math.sin(a) * fl, jag * 1.1, forksProb, w * 0.55, depth + 1);
          for (var s = 0; s < sub.paths.length; s++) out.paths.push(sub.paths[s]);
        }
      }
    }
    return out;
  }

  function strokeBolt(p, b, k, C, s, o) {
    if (k <= 0.02) return;
    if (s === undefined) s = 1;
    o = o || {};
    var lk = o.light !== undefined ? o.light : 0.5;
    var rs = p.resScale || 1;
    var coreR = o.core ? o.core * rs : (rs >= 1.8 ? 0.65 * rs : 0);
    for (var pi = 0; pi < b.paths.length; pi++) {
      var q = b.paths[pi], trunk = q.w >= 1;
      if (!trunk && k < 0.5) continue;
      var rh = (trunk ? (k > 0.6 ? 2.1 : 1.6) : 1.1) * s * rs;
      var rb = (trunk ? (k > 0.6 ? 1.3 : 0.8) : 0.5) * s * rs;
      var pts = o.upTo !== undefined && trunk ? q.pts.slice(0, Math.max(2, Math.ceil(q.pts.length * o.upTo))) : q.pts;
      lnWalkScreen(p, pts, function (sx, sy) {
        lnStamp(sx, sy, rh, 1);
        lnStamp(sx, sy, rb, trunk ? 3 : 2);
        if (trunk && k > 0.3) {
          if (coreR > 0.5) lnStamp(sx, sy, coreR, 4);
          else lnMark(sx, sy, 4);
        }
      });
      for (var i = 0; i < pts.length - 1; i += 3) {
        if (o.minY === undefined || pts[i][1] > o.minY) {
          p.glow(pts[i][0], pts[i][1], (trunk ? 14 : 7) * s, C[4], lk * k * q.w);
        }
      }
    }
    var a = o.a !== undefined ? o.a : 1;
    lnFlush(p, o.hero ? [C[3], C[6], C[7], C[7]] : [C[2], C[4], C[5], C[7]], [a, a, a, a]);
  }

  function crackleBolt(p, b, k, C, glowK, a) {
    if (k <= 0.02) return;
    if (glowK === undefined) glowK = 0.5;
    if (a === undefined) a = 1;
    var rs = p.resScale || 1;
    for (var pi = 0; pi < b.paths.length; pi++) {
      var q = b.paths[pi], thick = q.w >= 1;
      lnWalkScreen(p, q.pts, function (sx, sy) {
        if (k > 0.45 && thick) {
          lnStamp(sx, sy, 1.35 * rs, 1);
        }
        if (k > 0.25 && (thick || q.w > 0.4)) {
          lnStamp(sx, sy, 0.72 * rs, 2);
        }
        lnMark(sx, sy, thick && k > 0.3 ? 4 : 3);
      });
      for (var i = 0; i < q.pts.length - 1; i += 3) {
        p.glow(q.pts[i][0], q.pts[i][1], (thick ? 9 : 5) * (0.5 + k * 0.5), C[4], glowK * k * q.w);
      }
    }
    lnFlush(p, [C[3], C[5], C[5], C[7]], [Math.min(1, (k - 0.45) * 1.6) * a, a, a, a]);
  }

  function scorchFloor(p, cx, cy, rx, T0, fade, ry) {
    if (fade === undefined) fade = 1;
    if (fade <= 0) return;
    if (ry === undefined) ry = Math.max(2.5, rx * 0.14);
    var rs = p.resScale || 1;
    p.shade(cx - rx, cy, cx + rx, cy + ry, function (x, y, out) {
      var dx = (x - cx) / rx, dy = (y - cy) / ry;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1) return;
      var n = rand(Math.floor(x * rs), Math.floor(y * rs), 41);
      var T = T0 * (1.25 - d) - n * 0.35;
      if (T > 0.06) {
        var c = FIRE_RAMP[Math.min(FIRE_RAMP.length - 1, Math.floor((1 - Math.min(1, T)) * (FIRE_RAMP.length - 1)))];
        out.c = c;
        out.a = fade;
        out.l = c;
        out.k = 0.22 * T * fade;
      } else {
        out.c = d < 0.5 ? SOOT : SOOT2;
        out.a = (d < 0.95 - n * 0.3 ? 1 : 1 - d) * fade;
      }
    });
  }

  function heatColor(T) {
    return T > 0.06 ? FIRE_RAMP[Math.min(FIRE_RAMP.length - 1, Math.floor((1 - Math.min(1, T)) * (FIRE_RAMP.length - 1)))] : 0;
  }

  // ---- 虚空反发光（支持 6 参数矩形掩码版 & 4~5 参数圆形快捷版 unlight(p, cx, cy, r, k)） ----
  function unlight(p, x0, y0, x1, y1, darkFn, keep) {
    var L = p.L, w = p.w, ox = p.ox, oy = p.oy;
    if (typeof darkFn !== 'function') {
      var cx = x0, cy = y0, r = Math.max(1, x1 || 10), k = clamp(y1 === undefined ? 0.8 : y1);
      var keepC = 1 - k, r2 = r * r;
      p.disc(cx, cy, r, BLACK, k * 0.45);
      p.each(cx - r, cy - r, cx + r, cy + r, function (x, y, sx, sy) {
        var dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy > r2) return;
        var i = (sy - oy) * w + (sx - ox), d = L[i];
        if (!d) return;
        if (keepC <= 0.02) L[i] = 0;
        else L[i] = ((255 << 24) | ((((d >>> 16) & 255) * keepC) << 16) | ((((d >>> 8) & 255) * keepC) << 8) | ((d & 255) * keepC)) >>> 0;
      });
      return;
    }
    if (keep === undefined) keep = 0;
    p.each(x0, y0, x1, y1, function (x, y, sx, sy) {
      if (!darkFn(x, y)) return;
      var i = (sy - oy) * w + (sx - ox), d = L[i];
      if (!d) return;
      if (keep <= 0) L[i] = 0;
      else L[i] = ((255 << 24) | ((((d >>> 16) & 255) * keep) << 16) | ((((d >>> 8) & 255) * keep) << 8) | ((d & 255) * keep)) >>> 0;
    });
  }

  // ---- 环形快速扫描 ----
  function annulus(x, y, r0, r1, fn) {
    var r02 = r0 > 0 ? r0 * r0 : -1, r12 = r1 * r1;
    for (var py = Math.floor(y - r1); py <= Math.ceil(y + r1); py++) {
      var cy = py + 0.5, dy = cy - y, dy2 = dy * dy;
      if (dy2 >= r12) continue;
      var xo = Math.sqrt(r12 - dy2), xi = dy2 < r02 ? Math.sqrt(r02 - dy2) : 0;
      for (var px = Math.floor(x - xo), x1 = Math.ceil(x + xo); px <= x1; px++) {
        var cx = px + 0.5, dx = cx - x;
        if (xi > 0 && dx > -xi && dx < xi) {
          px = Math.max(px, Math.floor(x + xi) - 1);
          continue;
        }
        var d2 = dx * dx + dy2;
        if (d2 < r12 && d2 >= r02) fn(cx, cy, Math.sqrt(d2));
      }
    }
  }

  function halo(p, x, y, r0, r1, c, k) {
    if (r1 <= r0 || k <= 0.004) return;
    var col = hex(c), rs = p.resScale || 1;
    var sr0 = Math.max(0, r0) * rs, sr1 = r1 * rs, sw = Math.max(1, sr1 - sr0);
    var scx = p.toX(x, y), scy = p.toY(x, y);
    annulus(scx, scy, sr0, sr1, function (cx, cy, d) {
      var f = 1 - (d - sr0) / sw;
      p.add(Math.floor(cx), Math.floor(cy), col, f * f * k);
    });
  }

  function ringFast(p, x, y, r, w, c, a) {
    if (r <= 0) return;
    p.ring(x, y, r, w, c, a);
  }

  function ringLight(p, x, y, R, w, c, k) {
    if (w < 1 || k <= 0.004) return;
    var col = hex(c), rs = p.resScale || 1;
    var sR = R * rs, sw = w * rs;
    var scx = p.toX(x, y), scy = p.toY(x, y);
    annulus(scx, scy, Math.max(0, sR - sw), sR + sw, function (cx, cy, d) {
      var f = 1 - Math.abs(d - sR) / sw;
      p.add(Math.floor(cx), Math.floor(cy), col, f * f * k);
    });
  }

  // ---- 多面体岩石与山峰（高密物理像素超采样版） ----
  var RK_DIM = 128, RK_MASK = new Uint8Array(RK_DIM * RK_DIM), RK_FACE = new Int8Array(RK_DIM * RK_DIM);
  var SP_ROWS = 1200, SP_RL = new Float32Array(SP_ROWS), SP_RR = new Float32Array(SP_ROWS), SP_RU = new Float32Array(SP_ROWS);

  function stoneShape(R, n) {
    if (n === undefined) n = R.int(5, 7);
    var pts = [], a0 = R.range(0, TAU), squash = R.range(0.7, 1);
    for (var i = 0; i < n; i++) {
      var a = a0 + ((i + R.range(-0.28, 0.28)) * TAU) / n;
      var r = R.range(0.72, 1.12);
      pts.push([Math.cos(a) * r, Math.sin(a) * r * squash]);
    }
    return pts;
  }

  function inPoly(V, x, y) {
    var inside = false;
    for (var i = 0, j = V.length - 1; i < V.length; j = i++) {
      var xi = V[i][0], yi = V[i][1], xj = V[j][0], yj = V[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function drawRock(p, x, y, s, a, pts, S, alpha, white) {
    if (alpha === undefined) alpha = 1;
    var n = S.length, top = n - 2, ca = Math.cos(a), sa = Math.sin(a);
    var rs = p.resScale || 1, sr = s * rs;
    if (sr < 1.4) {
      p.dot(x, y, S[top - 1], alpha);
      p.dot(x + (p.invRes || 1), y, S[top - 3], alpha);
      return;
    }
    var scx = p.toX(x, y), scy = p.toY(x, y);
    var V = pts.map(function (pt) { return [(pt[0] * ca - pt[1] * sa) * sr, (pt[0] * sa + pt[1] * ca) * sr]; });
    var ang = V.map(function (pt) { return Math.atan2(pt[1], pt[0]); });
    var lit = V.map(function (pt, i) {
      var nxt = V[(i + 1) % V.length];
      var ex = nxt[0] - pt[0], ey = nxt[1] - pt[1], l = Math.hypot(ex, ey) || 1;
      var nx = ey / l, ny = -ex / l;
      if (nx * (pt[0] + nxt[0]) + ny * (pt[1] + nxt[1]) < 0) { nx = -nx; ny = -ny; }
      return nx * -0.6 + ny * -0.8;
    });
    var rad = Math.ceil(sr * 1.25);
    var X0 = Math.floor(scx) - rad - 1;
    var Y0 = Math.floor(scy) - rad - 1;
    var N = Math.min(RK_DIM - 2, 2 * rad + 3);
    for (var j = 0; j < N; j++) {
      for (var i = 0; i < N; i++) {
        var dx = X0 + i + 0.5 - scx, dy = Y0 + j + 0.5 - scy, k = j * RK_DIM + i;
        RK_MASK[k] = inPoly(V, dx, dy) ? 1 : 0;
        if (!RK_MASK[k]) continue;
        var g = Math.atan2(dy, dx), f = 0;
        for (var q = 0; q < ang.length; q++) {
          var a0 = ang[q], a1 = ang[(q + 1) % ang.length];
          var d = (g - a0) % TAU, span = (a1 - a0) % TAU;
          if (d < 0) d += TAU;
          if (span < 0) span += TAU;
          if (d <= span) { f = q; break; }
        }
        RK_FACE[k] = f;
      }
    }
    function atMask(ii, jj) {
      return ii >= 0 && jj >= 0 && ii < N && jj < N && RK_MASK[jj * RK_DIM + ii] === 1;
    }
    for (var jj = -1; jj <= N; jj++) {
      for (var ii = -1; ii <= N; ii++) {
        var X = X0 + ii, Y = Y0 + jj;
        if (!atMask(ii, jj)) {
          if (atMask(ii - 1, jj) || atMask(ii + 1, jj) || atMask(ii, jj - 1) || atMask(ii, jj + 1)) p.put(X, Y, S[0], alpha);
          continue;
        }
        if (white) { p.put(X, Y, WHITE, alpha); continue; }
        var L = lit[RK_FACE[jj * RK_DIM + ii]];
        var edge = !atMask(ii - 1, jj) || !atMask(ii + 1, jj) || !atMask(ii, jj - 1) || !atMask(ii, jj + 1);
        var c = L > 0.55 ? S[top] : L > 0.15 ? S[top - 1] : L > -0.3 ? S[top - 2] : S[top - 3];
        if (edge) c = L > 0.3 ? S[top + 1] : L < -0.2 ? S[Math.max(1, top - 4)] : c;
        p.put(X, Y, c, alpha);
      }
    }
  }

  function spikeLook(R) {
    var notches = [], strata = [];
    for (var i = 0, n = R.int(3, 5); i < n; i++) notches.push({ u: R.range(0.1, 0.8), side: R.sign(), d: R.range(0.8, 1.8) });
    for (var j = 0, m = R.int(2, 4); j < m; j++) strata.push(R.range(0.12, 0.8));
    return { notches: notches, strata: strata, slope: R.range(-0.25, 0.25), seed: R.int(1, 9999) };
  }

  function spikeCrack(R, u0, v0, dir) {
    var pts = [[u0, v0]], u = u0, v = v0;
    for (var i = 0; i < 9; i++) {
      u += R.range(0.03, 0.08);
      v += dir * R.range(0.05, 0.28) + R.range(-0.12, 0.12);
      if (u > 0.95 || Math.abs(v) > 1) break;
      pts.push([u, v]);
    }
    return pts;
  }

  function floorCrack(R, side, len) {
    var pts = [[0, 0]], x = 0;
    while (Math.abs(x) < len) {
      x += side * R.range(2, 5);
      pts.push([x, R.int(0, 2)]);
    }
    return pts;
  }

  function drawSpike(p, x, base, h, w, lean, sp, S, opts) {
    if (h < 1.5) return;
    opts = opts || {};
    var a = opts.a !== undefined ? opts.a : 1;
    var white = opts.white, glint = opts.glint !== undefined ? opts.glint : -1;
    var clip = opts.clip !== undefined ? opts.clip : 1;
    var floorY = opts.floor !== undefined ? opts.floor : Infinity;
    var half = opts.half || 0;
    var rs = p.resScale || 1;
    var xS = p.toX(x, base), baseS = p.toY(x, base), hS = h * rs, wS = w * rs, leanS = lean * rs;
    var floorYS = floorY === Infinity ? Infinity : p.toY(x, floorY);
    function hw(u, side) {
      var v = (wS / 2) * Math.pow(Math.max(0, 1 - u), 0.85) + 0.3 * rs;
      for (var ni = 0; ni < sp.notches.length; ni++) {
        var nc = sp.notches[ni];
        if (nc.side === side && u > nc.u && u < nc.u + 0.07) v -= nc.d * rs * (1 - u * 0.5);
      }
      return Math.max(0, v);
    }
    var Y0 = Math.floor(baseS - hS) - 2, NR = Math.min(SP_ROWS, Math.ceil(baseS) - Y0 + 2);
    for (var k = 0; k < NR; k++) {
      var u = (baseS - (Y0 + k + 0.5)) / hS;
      SP_RU[k] = u;
      if (u < 0 || u > 1 || Y0 + k + 0.5 > floorYS) { SP_RL[k] = Infinity; SP_RR[k] = -Infinity; }
      else { SP_RL[k] = xS + leanS * u - hw(u, -1); SP_RR[k] = xS + leanS * u + hw(u, 1); }
    }
    function inside(px, py) {
      var kk = py - Y0, fx = px + 0.5;
      if (kk < 0 || kk >= NR || fx < SP_RL[kk] || fx > SP_RR[kk]) return false;
      if (clip < 1 && SP_RU[kk] > clip + (rand(px, 77) - 0.5) * 0.07) return false;
      if (!half) return true;
      var q = ((fx - SP_RL[kk]) / Math.max(0.5, SP_RR[kk] - SP_RL[kk])) * 2 - 1;
      return half < 0 ? q < -0.18 : q >= -0.18;
    }
    var X0 = Math.floor(xS - wS / 2 - Math.abs(leanS) - 2), X1 = Math.ceil(xS + wS / 2 + Math.abs(leanS) + 2);
    for (var py = Math.floor(baseS - hS) - 1; py < Math.ceil(baseS); py++) {
      for (var px = X0; px <= X1; px++) {
        if (!inside(px, py)) {
          if (py + 0.5 <= floorYS && (inside(px - 1, py) || inside(px + 1, py) || inside(px, py + 1) || (inside(px, py - 1) && py < baseS - 1))) {
            p.put(px, py, S[0], a);
          }
          continue;
        }
        if (white) { p.put(px, py, WHITE, a); continue; }
        var k0 = py - Y0, u0 = SP_RU[k0], c = xS + leanS * u0, l = SP_RL[k0], r = SP_RR[k0], fx = px + 0.5;
        var bandIdx = 0, st = false;
        for (var si = 0; si < sp.strata.length; si++) {
          var d = u0 * hS - sp.strata[si] * hS - sp.slope * (fx - c);
          if (d > 0) bandIdx++;
          if (Math.abs(d) < 0.5 * rs) st = true;
        }
        var jog = (rand(bandIdx, sp.seed) - 0.5) * 0.3;
        var q = ((fx - l) / Math.max(0.5, r - l)) * 2 - 1, qr = -0.18 + jog;
        var ci;
        if (u0 > 0.93) ci = q < qr + 0.3 ? 7 : 5;
        else if (Math.abs(q - qr) < Math.max(0.09, 0.55 * rs / Math.max(1, r - l))) ci = 7;
        else if (q < qr) ci = fx - l < rs ? 7 : q < -0.5 + jog ? 6 : 5;
        else ci = r - fx < rs ? 3 : q < 0.38 + jog ? 4 : 2;
        if (st && ci < 7) ci -= 1;
        var fleck = rand(px * 7 + 3, py * 13 + 5);
        if (fleck < 0.035) ci = q < qr ? 7 : ci - 1;
        else if (fleck > 0.965) ci -= 1;
        if (glint >= 0 && q < qr + 0.1) {
          var gg = Math.abs(u0 - glint);
          if (gg < 0.035) ci = 8;
          else if (gg < 0.07) ci = Math.max(ci, 7);
        }
        p.put(px, py, ci >= 8 ? WHITE : S[clamp(ci, 0, S.length - 1)], a);
      }
    }
    if (opts.cracks && opts.crack > 0) {
      for (var cci = 0; cci < opts.cracks.length; cci++) {
        var path = opts.cracks[cci], m = Math.max(1, Math.floor(path.length * opts.crack));
        for (var pk = 1; pk < m; pk++) {
          var uA = path[pk - 1][0], vA = path[pk - 1][1], uB = path[pk][0], vB = path[pk][1];
          if (uB > clip) break;
          var ax = x + lean * uA + vA * (hw(uA, vA < 0 ? -1 : 1) / rs), ay = base - uA * h;
          var bx = x + lean * uB + vB * (hw(uB, vB < 0 ? -1 : 1) / rs), by = base - uB * h;
          if (!inside(Math.floor(p.toX(ax, ay)), Math.floor(p.toY(ax, ay))) || !inside(Math.floor(p.toX(bx, by)), Math.floor(p.toY(bx, by)))) continue;
          var hot = opts.heat || 0, Gl = opts.glowRamp;
          if (hot > 0.05 && Gl) {
            p.line(ax + 0.6, ay, bx + 0.6, by, S[0], a);
            p.line(ax, ay, bx, by, hot > 0.7 ? Gl[4] : hot > 0.4 ? Gl[3] : hot > 0.2 ? Gl[2] : Gl[1], a);
            if (pk % 2 === 0) p.glow(bx, by, 7, Gl[2], 0.35 * hot);
          } else {
            p.line(ax, ay, bx, by, S[0], a);
            p.dot(bx + 0.6, by - 0.6, S[6], a * 0.7);
          }
        }
      }
    }
  }

  // ---- 水滴、涟漪、泡沫、水雾（借鉴 pixelfx water/_lib.js） ----
  function waterBead(p, x, y, vx, vy, s, C, a) {
    if (a === undefined) a = 1;
    var sp = Math.hypot(vx, vy) || 1, ux = vx / sp, uy = vy / sp, tail = Math.min(5, sp * 0.011);
    if (tail >= 1) {
      p.line(x - ux * (tail + 1), y - uy * (tail + 1), x - ux * 1.2, y - uy * 1.2, function (u) {
        return u < 0.45 ? C[3] : s > 1 ? C[5] : C[4];
      }, a);
    }
    if (s >= 3) {
      p.circle(x, y, 1.75, C[4], a);
      p.circle(x - 0.25, y - 0.25, 1.15, C[6], a);
      p.dot(x - 0.7, y - 0.7, WHITE, a);
    } else if (s >= 2) {
      var X = Math.floor(x), Y = Math.floor(y);
      p.dot(X, Y, WHITE, a); p.dot(X + 1, Y, C[6], a);
      p.dot(X, Y + 1, C[5], a); p.dot(X + 1, Y + 1, C[4], a);
    } else {
      p.dot(x, y, sp > 160 ? C[6] : C[5], a);
    }
  }

  function WaterDrops(opts) {
    opts = opts || {};
    this.sy = opts.sy !== undefined ? opts.sy : 0.22;
    this.g = opts.g !== undefined ? opts.g : 820;
    this.drag = opts.drag !== undefined ? opts.drag : 0.35;
    this.onLand = opts.onLand || null;
    this.list = [];
  }
  WaterDrops.prototype.add = function (d) {
    var life = d.life !== undefined ? d.life : 4;
    this.list.push(Object.assign({ x: 0, z: 0, h: 0, vx: 0, vz: 0, vh: 0, s: 1, delay: 0 }, d, { life: life, max: life }));
  };
  WaterDrops.prototype.update = function (dt) {
    var k = this.drag * dt;
    for (var i = this.list.length - 1; i >= 0; i--) {
      var d = this.list[i];
      if (d.delay > 0) { d.delay -= dt; continue; }
      if ((d.life -= dt) <= 0) { this.list.splice(i, 1); continue; }
      d.vh -= this.g * dt;
      d.vx -= d.vx * k; d.vz -= d.vz * k; d.vh -= d.vh * k * 0.5;
      d.x += d.vx * dt; d.z += d.vz * dt; d.h += d.vh * dt;
      if (d.h <= 0 && d.vh < 0) {
        d.h = 0;
        this.list.splice(i, 1);
        if (this.onLand) this.onLand(d);
      }
    }
  };
  WaterDrops.prototype.draw = function (p, C, layer) {
    for (var i = 0; i < this.list.length; i++) {
      var d = this.list[i];
      if (d.delay > 0 || (layer === 'back' && d.z >= 0) || (layer === 'front' && d.z < 0)) continue;
      var x = d.x, y = d.z * this.sy - d.h;
      waterBead(p, x, y, d.vx, d.vz * this.sy - d.vh, d.s, C, Math.min(1, d.life / 0.2));
      p.glow(x, y, 2.5 + d.s, C[5], 0.1 + 0.05 * d.s);
    }
  };

  function WaterRipples(opts) {
    opts = opts || {};
    this.sy = opts.sy !== undefined ? opts.sy : 0.22;
    this.list = [];
    this.seq = 0;
  }
  WaterRipples.prototype.add = function (x, z, r0, r1, life, o) {
    o = o || {};
    this.list.push({
      x: x, z: z, r0: r0, r1: r1, life: life,
      age: -(o.delay || 0), k: o.k !== undefined ? o.k : 1,
      n: o.n !== undefined ? o.n : 2, gap: o.gap !== undefined ? o.gap : 3,
      hot: o.hot !== undefined ? o.hot : 0.1, seed: ++this.seq,
    });
  };
  WaterRipples.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      if ((this.list[i].age += dt) >= this.list[i].life) this.list.splice(i, 1);
    }
  };
  WaterRipples.prototype.draw = function (p, C, half) {
    if (half === undefined) half = 0;
    for (var qi = 0; qi < this.list.length; qi++) {
      var q = this.list[qi];
      if (q.age < 0) continue;
      var u = q.age / q.life;
      var r = q.r0 + (q.r1 - q.r0) * (1 - Math.pow(1 - u, 2.6));
      var k = q.k * Math.pow(1 - u, 1.7);
      if (k <= 0.02 || r < 0.5) continue;
      var cy = q.z * this.sy, gap = q.gap * (0.55 + 0.6 * u);
      for (var j = 0; j < q.n; j++) {
        var rr = r - j * gap;
        if (rr < 0.6) break;
        var kj = k * (1 - j * 0.42), m = Math.max(8, Math.ceil(rr * TAU * 1.2 * (p.resScale || 1)));
        var need = 1.15 - 2.3 * Math.min(1, kj * 1.25);
        for (var i = 0; i < m; i++) {
          var a = (i / m) * TAU, s = Math.sin(a), near = s > 0;
          if ((half > 0 && !near) || (half < 0 && near)) continue;
          if (noise(a * 4.7 + q.seed * 13.1 + j * 5.3, q.seed) * 0.65 + noise(a * 11.3 + q.seed * 7.7, q.seed + 3) * 0.35 < need) continue;
          var lit = kj * (near ? 1 : 0.7) * (0.88 - 0.12 * Math.cos(a));
          var col = q.age < q.hot && near && j === 0 ? WHITE : C[lit > 0.7 ? 6 : lit > 0.38 ? 5 : 4];
          var px = q.x + Math.cos(a) * rr, py = cy + s * rr * this.sy;
          p.dot(px, py, col);
          if (j === 0) p.light(px, py, C[4], 0.3 * lit);
        }
      }
    }
  };

  function WaterMist() { this.list = []; }
  WaterMist.prototype.add = function (x, y, vx, vy, r0, r1, life, c, a, delay) {
    this.list.push({ x: x, y: y, vx: vx, vy: vy, r0: r0, r1: r1, life: life, max: life, c: hex(c), a: a || 0.25, delay: delay || 0 });
  };
  WaterMist.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      var m = this.list[i];
      if (m.delay > 0) { m.delay -= dt; continue; }
      if ((m.life -= dt) <= 0) { this.list.splice(i, 1); continue; }
      m.vx -= m.vx * 2.4 * dt;
      m.vy -= m.vy * 2.4 * dt + 7 * dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
    }
  };
  WaterMist.prototype.draw = function (p, haze) {
    for (var i = 0; i < this.list.length; i++) {
      var m = this.list[i];
      if (m.delay > 0) continue;
      var age = 1 - m.life / m.max;
      var r = m.r0 + (m.r1 - m.r0) * (1 - Math.pow(1 - age, 2.2));
      var a = m.a * Math.min(1, age / 0.12) * Math.pow(1 - age, 1.4);
      if (a < 0.01) continue;
      p.disc(m.x, m.y, r, m.c, a * 0.6);
      p.disc(m.x - r * 0.2, m.y - r * 0.32, r * 0.55, WHITE, a * 0.16);
      if (haze) p.glow(m.x, m.y, r * 1.4, haze, 0.15 * a);
    }
  };

  function waterBillow(p, x, y, r, C, a) {
    if (a === undefined) a = 1;
    if (r < 0.9) { p.dot(x, y, C[6], a); return; }
    p.circle(x + r * 0.12, y + r * 0.2, r, C[4], a);
    p.circle(x, y, r * 0.84, C[6], a);
    if (r > 1.6) p.circle(x - r * 0.3, y - r * 0.32, r * 0.46, WHITE, a);
  }

  // ---- 火焰舌与冷却火球辅助（用于火龙卷/轰炎） ----
  var FLAME_LAYERS = [[1, 1, 6], [0.76, 0.86, 4], [0.54, 0.68, 2], [0.3, 0.42, 0]];
  var FLAME_BACK_LAYERS = [[1, 1, 7], [0.76, 0.86, 5], [0.54, 0.68, 3], [0.3, 0.42, 2]];

  /** 快捷摇曳像素火舌：输入常规 暗->亮 调色板 pal，按物理超采样逐细行绘制外焰/中焰/亮芯 */
  function drawFlame(p, x, y, w, h, pal, phase, alpha, seed) {
    if (h < 2 || w < 1 || alpha <= 0.02) return;
    var n = pal.length, sd = seed || 1;
    var rs = p.resScale || 1, invRs = 1 / rs;
    var baseSx = p.toX(x, y), baseSy = p.toY(x, y);
    var layers = [
      [1.0, 1.0, Math.max(1, Math.floor(n * 0.28))],
      [0.74, 0.84, Math.max(1, Math.floor(n * 0.55))],
      [0.48, 0.62, Math.min(n - 1, Math.floor(n * 0.82))],
      [0.24, 0.36, n - 1],
    ];
    for (var li = 0; li < layers.length; li++) {
      var lw = layers[li][0], lh = layers[li][1], c = pal[layers[li][2]];
      var L = h * lh, maxR = Math.ceil(L * rs);
      for (var sr = 0; sr <= maxR; sr++) {
        var r = sr * invRs;
        var u = r / Math.max(1, L);
        var env = Math.pow(Math.max(0, 1 - u), 0.82) * Math.min(1, (r + 1.4) / 3.2);
        var half = (w * lw * env + Math.sin(r * 0.55 - phase * 1.4 + sd * 2.1) * (0.45 * lw)) * rs;
        if (half < 0.35) continue;
        var sway = Math.sin(u * 4.2 - phase + sd * 1.7) * (w * 0.42) * u * rs;
        var cx = baseSx + sway, Y = Math.round(baseSy - sr);
        for (var px = Math.round(cx - half), x1 = Math.round(cx + half); px <= x1; px++) {
          p.put(px, Y, c, alpha);
        }
      }
    }
  }

  /** 像素着色器绘制真实几何旋转「太极双鱼阴阳大圆盘」 */
  function drawTaijiDisc(p, cx, cy, r, rot, lightCol, darkCol, rimCol, alpha) {
    if (alpha <= 0.02 || r < 4) return;
    var cosR = Math.cos(-rot), sinR = Math.sin(-rot);
    var halfR = r * 0.5, hr2 = halfR * halfR, eyeR2 = (r * 0.145) * (r * 0.145);
    var pad = Math.ceil(r + 2);
    p.shade(cx - pad, cy - pad, cx + pad, cy + pad, function (x, y, o) {
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > (r + 1.4) * (r + 1.4)) return;
      if (d2 >= (r - 1.3) * (r - 1.3)) { o.c = rimCol; o.a = alpha; return; }
      var rx = dx * cosR - dy * sinR;
      var ry = dx * sinR + dy * cosR;
      var isLight = rx >= 0;
      var du2 = rx * rx + (ry + halfR) * (ry + halfR);
      var dd2 = rx * rx + (ry - halfR) * (ry - halfR);
      if (du2 <= hr2) isLight = true;
      if (dd2 <= hr2) isLight = false;
      var isEye = false;
      if (du2 <= eyeR2) { isLight = false; isEye = true; }
      else if (dd2 <= eyeR2) { isLight = true; isEye = true; }
      if (isEye) { o.c = isLight ? WHITE : darkCol; o.a = alpha; }
      else { o.c = isLight ? lightCol : darkCol; o.a = alpha * (isLight ? 0.94 : 0.88); }
    });
  }

  /** 像素体渲染多瓣立体仙莲（支持碧玉莲、噬心妖莲、起死回生金莲等） */
  function drawPixelLotus(p, cx, cy, rx, ry, petals, rot, pal, alpha, openK) {
    if (alpha <= 0.02 || rx < 3) return;
    var ok = clamp(openK == null ? 1 : openK);
    var curRx = rx * (0.35 + 0.65 * ok), curRy = ry * (0.45 + 0.55 * ok);
    for (var i = 0; i < petals; i++) {
      var a = rot + (i / petals) * TAU;
      var tipX = cx + Math.cos(a) * curRx * 1.15;
      var tipY = cy + Math.sin(a) * curRy * 1.05 - 3.5 * ok;
      var midX = cx + Math.cos(a) * curRx * 0.56;
      var midY = cy + Math.sin(a) * curRy * 0.54;
      var nx = -Math.sin(a) * curRx * 0.24, ny = Math.cos(a) * curRy * 0.24;
      p.poly([
        [cx, cy + 1],
        [midX + nx, midY + ny],
        [tipX, tipY],
        [midX - nx, midY - ny],
      ], i % 2 === 0 ? pal[Math.min(2, pal.length - 1)] : pal[Math.min(3, pal.length - 1)], alpha * 0.88);
      p.line(cx, cy, tipX, tipY, pal[pal.length - 1], alpha * 0.55);
    }
    p.disc(cx, cy - 1, Math.max(2, curRx * 0.22), WHITE, alpha * 0.9);
    p.glow(cx, cy - 1, curRx * 1.15, pal[Math.min(3, pal.length - 1)], 0.34 * alpha);
  }

  /** 实体像素飞剑（带剑身、血槽脊线、十字剑格、剑柄剑首） */
  function drawPixelSword(p, cx, cy, len, angle, pal, alpha, widthScale) {
    if (alpha <= 0.02 || len < 6) return;
    var ws = widthScale || 1, ca = Math.cos(angle), sa = Math.sin(angle);
    var nx = -sa, ny = ca;
    var tipX = cx + ca * len * 0.62, tipY = cy + sa * len * 0.62;
    var baseX = cx - ca * len * 0.24, baseY = cy - sa * len * 0.24;
    var pomX = cx - ca * len * 0.44, pomY = cy - sa * len * 0.44;
    var bw = Math.max(1.8, len * 0.085) * ws;
    var gw = Math.max(3.5, len * 0.22) * ws;
    // 剑身多边形
    p.poly([
      [tipX, tipY],
      [cx + ca * len * 0.4 + nx * bw, cy + sa * len * 0.4 + ny * bw],
      [baseX + nx * bw * 1.15, baseY + ny * bw * 1.15],
      [baseX - nx * bw * 1.15, baseY - ny * bw * 1.15],
      [cx + ca * len * 0.4 - nx * bw, cy + sa * len * 0.4 - ny * bw],
    ], pal[Math.min(3, pal.length - 1)], alpha);
    // 剑脊高光血槽
    p.line(baseX, baseY, tipX, tipY, WHITE, alpha * 0.92);
    // 十字剑格与剑柄剑首
    p.beam(baseX - nx * gw, baseY - ny * gw, baseX + nx * gw, baseY + ny * gw, Math.max(1.6, bw * 0.9), pal[Math.min(4, pal.length - 1)], alpha);
    p.beam(baseX, baseY, pomX, pomY, Math.max(1.4, bw * 0.7), pal[Math.min(1, pal.length - 1)], alpha);
    p.disc(pomX, pomY, Math.max(1.5, bw * 0.85), pal[Math.min(4, pal.length - 1)], alpha);
  }

  /** 逐节像素金属锁链（支持弧度下垂与节环交替亮暗） */
  function drawPixelChain(p, x0, y0, x1, y1, sag, pal, alpha, linkLen) {
    if (alpha <= 0.02) return;
    var dist = Math.hypot(x1 - x0, y1 - y0);
    if (dist < 4) return;
    var step = Math.max(4, linkLen || 5.5);
    var count = Math.max(2, Math.floor(dist / step));
    for (var i = 0; i < count; i++) {
      var u0 = i / count, u1 = (i + 1) / count, um = (u0 + u1) * 0.5;
      var ax = x0 + (x1 - x0) * u0, ay = y0 + (y1 - y0) * u0 + Math.sin(u0 * Math.PI) * sag;
      var bx = x0 + (x1 - x0) * u1, by = y0 + (y1 - y0) * u1 + Math.sin(u1 * Math.PI) * sag;
      var mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
      if ((i & 1) === 0) {
        // 平面椭圆链环
        var ang = Math.atan2(by - ay, bx - ax), nx = -Math.sin(ang) * 1.9, ny = Math.cos(ang) * 1.9;
        p.line(ax + nx, ay + ny, bx + nx, by + ny, pal[Math.min(3, pal.length - 1)], alpha);
        p.line(ax - nx, ay - ny, bx - nx, by - ny, pal[Math.min(2, pal.length - 1)], alpha);
        p.dot(mx + nx * 0.7, my + ny * 0.7, WHITE, alpha * 0.8);
      } else {
        // 垂直视角连接链节
        p.beam(ax, ay, bx, by, 1.8, pal[Math.min(4, pal.length - 1)], alpha);
      }
    }
  }

  function flameTongue(p, x, y, h, w, sx, N, n, H, layers, jit, wob) {
    if (h < 1) return;
    if (!layers) layers = FLAME_LAYERS;
    if (jit === undefined) jit = 0.5;
    if (wob === undefined) wob = 1.1;
    var rs = p.resScale || 1, invRs = 1 / rs;
    var baseSx = p.toX(x, y), baseSy = p.toY(x, y);
    for (var li = 0; li < layers.length; li++) {
      var lw = layers[li][0], lh = layers[li][1], ri = layers[li][2];
      var L = h * lh, c = H[ri], maxR = Math.ceil(L * rs);
      for (var sr = 0; sr <= maxR; sr++) {
        var r = sr * invRs;
        var u = r / Math.max(1, L);
        var half = (w * lw * Math.pow(Math.max(0, 1 - u), 0.85) * Math.min(1, (r + 1.5) / 3.5) + N(9, n, r * 0.45) * jit) * rs;
        if (half < 0.3) continue;
        var cx = baseSx + (sx * u * u * lh + N(4, n + 7, r * 0.2) * u * wob) * rs;
        var Y = Math.round(baseSy - sr);
        for (var px = Math.round(cx - half), x1 = Math.round(cx + half); px <= x1; px++) p.put(px, Y, c, 1);
      }
    }
  }

  function firePuff(p, x, y, k, size, frac, H, glowK, tx, ty) {
    if (glowK === undefined) glowK = 0.18;
    if (tx === undefined) tx = 0;
    if (ty === undefined) ty = -1;
    var age = 1 - k, n = H.length, heat = Math.min(0.999, Math.pow(age, 0.62) + frac * 0.1);
    var idx = Math.min(n - 2, Math.floor(heat * (n - 1)));
    var r = size * (0.55 + 0.45 * Math.min(1, age * 7)) * (1 - age * 0.55), c = H[idx];
    if (idx >= n - 2) { p.disc(x, y, r, c, Math.min(1, k * 3) * 0.85); return; }
    p.circle(x, y, r, H[Math.min(n - 1, idx + 2)]);
    if (r > 1.6 && ty > -0.99) p.circle(x + tx * r * 1.5, y + ty * r * 1.5, r * 0.3, H[Math.min(n - 1, idx + 1)]);
    p.circle(x - r * 0.16, y - r * 0.22, r * 0.78, c);
    if (r > 1.6) p.circle(x + tx * r * 0.9, y + ty * r * 0.9, r * 0.42, c);
    if (idx <= 3 && r > 1.8) p.circle(x - r * 0.28, y - r * 0.34, r * 0.36, H[Math.max(0, idx - 1)]);
    if (idx < 6) p.glow(x, y, r * 2.4 + 2, c, glowK * k);
  }

  function floorLight(p, x, y, rx, ry, c, k) {
    if (k <= 0.004 || rx < 1 || ry < 0.5) return;
    p.shade(x - rx, y - ry, x + rx, y + ry, function (px, py, out) {
      var dx = (px - x) / rx, dy = (py - y) / ry, d = dx * dx + dy * dy;
      if (d >= 1) return;
      var f = 1 - Math.sqrt(d);
      out.l = c;
      out.k = f * f * k;
    });
  }

  // ================= 双层战场像素舞台管理器 (PixelStage) =================
  function PixelStage(opts) {
    this.shellEl = opts.shellEl;
    this.groundHost = opts.groundHost || opts.skyHost;
    this.skyHost = opts.skyHost;
    this.production = !!opts.production;
    this.onHitEvent = opts.onHitEvent || opts.onHit || null;
    this.onStats = opts.onStats || null;

    // 默认 2x 原版复古像素粒度（画廊支持 0.5x/1x/2x/3x 切换，正式服固定 2x 原版复古）
    this.pixelScale = opts.pixelScale !== undefined ? clamp(Number(opts.pixelScale) || 2, 0.5, 4) : 2;
    this.resScale = DESIGN_PIXEL_SCALE / this.pixelScale;
    this.timeScale = opts.timeScale || 1;
    this.lightMultiplier = opts.lightMultiplier || 1;

    this.groundCanvas = document.createElement('canvas');
    this.skyCanvas = document.createElement('canvas');
    this.groundCanvas.className = 'pixelfx-canvas is-ground';
    this.skyCanvas.className = 'pixelfx-canvas is-sky';
    if (this.groundHost && this.groundHost !== this.skyHost) {
      this.groundHost.innerHTML = '';
      this.groundHost.appendChild(this.groundCanvas);
    }
    if (this.skyHost) {
      this.skyHost.innerHTML = '';
      if (this.groundHost === this.skyHost) {
        this.skyHost.appendChild(this.groundCanvas);
      }
      this.skyHost.appendChild(this.skyCanvas);
    }

    this.gCtx = this.groundCanvas.getContext('2d', { alpha: true });
    this.sCtx = this.skyCanvas.getContext('2d', { alpha: true });
    this.gCtx.imageSmoothingEnabled = false;
    this.sCtx.imageSmoothingEnabled = false;

    this.w = 320;
    this.h = 180;
    this.fbW = 320;
    this.fbH = 180;
    this.cssW = 640;
    this.cssH = 360;
    this.gFrame = null;
    this.sFrame = null;
    this.gPainter = null;
    this.sPainter = null;
    this.gImg = null;
    this.sImg = null;
    this.gOut32 = null;
    this.sOut32 = null;

    this.active = [];
    this.persistents = [];
    this.rafId = 0;
    this.lastTime = 0;
    this.hitStopTimer = 0;
    this.shakeTimer = 0;
    this.shakeDur = 0;
    this.shakeAmp = 0;
    this.seedCounter = 100;

    // 实时性能指标
    this.metrics = {
      fps: 0,
      renderMs: 0,
      simMs: 0,
      w: 0,
      h: 0,
      activeCount: 0,
      persistentCount: 0,
      particleCount: 0,
      idle: true,
    };
    this._fpsFrames = 0;
    this._fpsAcc = 0;
    this._lastStatEmit = 0;

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      var self = this;
      this._ro = new ResizeObserver(function () { self.resize(); });
      this._ro.observe(this.shellEl);
    }
  }

  PixelStage.prototype.setPixelScale = function (scaleVal) {
    this.pixelScale = clamp(Number(scaleVal) || 1, 0.5, 4);
    this.resize();
  };

  PixelStage.prototype.setTimeScale = function (ts) {
    this.timeScale = clamp(ts, 0.1, 2.5);
  };

  PixelStage.prototype.setLightMultiplier = function (lk) {
    this.lightMultiplier = clamp(lk, 0.3, 1.8);
  };

  PixelStage.prototype.resize = function () {
    var rect = this.shellEl.getBoundingClientRect();
    var cssW = Math.max(120, Math.round(rect.width));
    var cssH = Math.max(120, Math.round(rect.height));
    var resScale = DESIGN_PIXEL_SCALE / this.pixelScale;
    var fbW = Math.max(80, Math.round(cssW / this.pixelScale));
    var fbH = Math.max(80, Math.round(cssH / this.pixelScale));
    var logicW = fbW / resScale;
    var logicH = fbH / resScale;
    if (fbW === this.fbW && fbH === this.fbH && resScale === this.resScale && this.gFrame) {
      this.cssW = cssW;
      this.cssH = cssH;
      return;
    }
    this.cssW = cssW;
    this.cssH = cssH;
    this.resScale = resScale;
    this.fbW = fbW;
    this.fbH = fbH;
    this.w = logicW;
    this.h = logicH;

    this.groundCanvas.width = fbW;
    this.groundCanvas.height = fbH;
    this.skyCanvas.width = fbW;
    this.skyCanvas.height = fbH;

    this.gFrame = createFrame(fbW, fbH, 0, 0, resScale);
    this.sFrame = createFrame(fbW, fbH, 0, 0, resScale);
    this.gPainter = new Painter(this.gFrame);
    this.sPainter = new Painter(this.sFrame);
    this.gImg = this.gCtx.createImageData(fbW, fbH);
    this.sImg = this.sCtx.createImageData(fbW, fbH);
    this.gOut32 = new Uint32Array(this.gImg.data.buffer);
    this.sOut32 = new Uint32Array(this.sImg.data.buffer);

    this.metrics.w = fbW;
    this.metrics.h = fbH;
    this._emitMetrics(true);
  };

  /** 把 DOM 元素位置换算到当前逻辑艺术像素坐标系 */
  PixelStage.prototype.measureEl = function (el) {
    if (!el) return null;
    var sr = this.shellEl.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    if (!sr.width || !sr.height) return null;
    var sx = this.w / sr.width;
    var sy = this.h / sr.height;
    var cx = (r.left + r.width * 0.5 - sr.left) * sx;
    var cy = (r.top + r.height * 0.5 - sr.top) * sy;
    var footY = (r.bottom - sr.top) * sy;
    var headY = (r.top - sr.top) * sy;
    return {
      x: cx,
      y: cy,
      footY: footY,
      headY: headY,
      w: r.width * sx,
      h: r.height * sy,
    };
  };

  /** 触发顿帧与震屏 + 角色反馈（正式生产模式跳过整屏 transform 震屏与顿帧，避免干扰界面浮字与弹窗） */
  PixelStage.prototype.triggerHit = function (info) {
    if (!info) return;
    if (!this.production) {
      if (info.stop && info.stop > 0) {
        this.hitStopTimer = Math.max(this.hitStopTimer, info.stop);
      }
      if (info.shake && info.shake > 0) {
        this.shakeTimer = Math.max(this.shakeTimer, info.shake);
        this.shakeDur = Math.max(this.shakeDur, info.shake);
        this.shakeAmp = Math.max(this.shakeAmp, info.amp || 3);
      }
    }
    if (this.onHitEvent) this.onHitEvent(info);
  };

  /** 播放一个 PixelFX 特效实例（统一画布世界坐标，严格区分起点 / 主目标 / 次要目标） */
  PixelStage.prototype.spawn = function (fxDef, ctx) {
    if (!fxDef || typeof fxDef.create !== 'function') return null;
    if (this.production && typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;
    this.resize();
    var seed = ++this.seedCounter;
    var self = this;
    var primary = ctx.primaryTarget || (ctx.targets && ctx.targets[0]) || ctx.caster;
    var secondaries = ctx.secondaryTargets || [];
    var caster = ctx.caster || primary;
    var dir = primary && caster && primary.x < caster.x ? -1 : 1;
    var isVerticalDuel = !!(primary && caster && Math.abs(primary.y - caster.y) > Math.abs(primary.x - caster.x) * 1.4);
    var origin = caster ? {
      id: caster.id,
      x: caster.x,
      y: caster.y,
      footY: caster.footY,
      headY: caster.headY,
      w: caster.w,
      h: caster.h,
      dir: dir,
      frontX: isVerticalDuel ? caster.x : caster.x + dir * Math.max(8, caster.w * 0.34),
    } : { id: '', x: this.w * 0.25, y: this.h * 0.5, footY: this.h * 0.66, headY: this.h * 0.34, w: 28, h: 40, dir: 1, frontX: this.w * 0.25 + 10 };

    var allTargets = primary ? [primary].concat(secondaries) : secondaries.slice();
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minHeadY = Infinity, maxFootY = -Infinity;
    for (var bi = 0; bi < allTargets.length; bi++) {
      var bu = allTargets[bi];
      var hw = Math.max(12, (bu.w || 28) * 0.5);
      if (bu.x - hw < minX) minX = bu.x - hw;
      if (bu.x + hw > maxX) maxX = bu.x + hw;
      if (bu.y < minY) minY = bu.y;
      if (bu.y > maxY) maxY = bu.y;
      if (bu.headY < minHeadY) minHeadY = bu.headY;
      if (bu.footY > maxFootY) maxFootY = bu.footY;
    }
    var targetBounds = allTargets.length ? {
      minX: minX,
      maxX: maxX,
      cx: (minX + maxX) * 0.5,
      cy: (minHeadY + maxFootY) * 0.5,
      spanW: Math.max(36, maxX - minX),
      halfW: Math.max(18, (maxX - minX) * 0.5),
      spanH: Math.max(54, maxFootY - minHeadY),
      halfH: Math.max(27, (maxFootY - minHeadY) * 0.5),
      minY: minY,
      maxY: maxY,
      headY: minHeadY,
      footY: maxFootY,
      count: allTargets.length,
    } : {
      minX: this.w * 0.55,
      maxX: this.w * 0.9,
      cx: this.w * 0.72,
      cy: this.h * 0.55,
      spanW: this.w * 0.35,
      halfW: this.w * 0.175,
      spanH: this.h * 0.5,
      halfH: this.h * 0.25,
      minY: this.h * 0.42,
      maxY: this.h * 0.65,
      headY: this.h * 0.3,
      footY: this.h * 0.8,
      count: 1,
    };

    var env = {
      w: this.w,
      h: this.h,
      pixelScale: this.pixelScale,
      seed: seed,
      dir: dir,
      origin: origin,
      caster: origin,
      primaryTarget: primary,
      primary: primary,
      secondaryTargets: secondaries,
      targets: allTargets,
      targetBounds: targetBounds,
      allies: ctx.allies || [],
      enemies: ctx.enemies || [],
      sideCenter: ctx.sideCenter || primary || { x: this.w * 0.72, y: this.h * 0.55, footY: this.h * 0.7 },
      allyCenter: ctx.allyCenter || origin,
      isPortrait: !!ctx.isPortrait,
      extra: ctx.extra || null,
      hit: function (info) { self.triggerHit(info); },
    };
    var inst = fxDef.create(env);
    var maxDur = Math.min(0.6, inst.duration || fxDef.duration || 0.58);
    var entry = {
      id: fxDef.id,
      name: fxDef.name,
      duration: maxDur,
      t: 0,
      inst: inst,
      originX: inst.originX !== undefined ? inst.originX : 0,
      originY: inst.originY !== undefined ? inst.originY : 0,
      flip: !!inst.flip,
    };
    this.active.push(entry);
    this._ensureLoop();
    return entry;
  };

  /** 挂载或替换常驻循环特效（Buff 挂身环绕 / 地面阵盘大阵 / 心法周天护体 / 吟唱蓄力阵） */
  PixelStage.prototype.setPersistent = function (key, fxDef, ctx) {
    if (!fxDef || typeof fxDef.createPersistent !== 'function') return null;
    if (this.production && typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;
    this.removePersistent(key);
    var seed = ++this.seedCounter * 977;
    var env = {
      w: this.w,
      h: this.h,
      pixelScale: this.pixelScale,
      seed: seed,
      isPortrait: !!(ctx && ctx.isPortrait),
      targetId: ctx && ctx.targetId,
      side: (ctx && ctx.side) || 'ally',
      extra: (ctx && ctx.extra) || null,
      resolveAnchor: ctx && ctx.resolveAnchor ? ctx.resolveAnchor : function () {
        return { x: this.w * 0.5, y: this.h * 0.5, headY: this.h * 0.35, footY: this.h * 0.65, w: 32, h: 52, halfW: 32, halfH: 30 };
      }.bind(this),
    };
    var inst = fxDef.createPersistent(env);
    if (!inst) return null;
    var entry = {
      key: key,
      id: fxDef.id,
      name: fxDef.name,
      t: 0,
      fadeOutDur: 0,
      fadeOutElapsed: 0,
      inst: inst,
      env: env,
    };
    this.persistents.push(entry);
    this._ensureLoop();
    return entry;
  };

  /** 平滑淡出并移除指定常驻特效 */
  PixelStage.prototype.stopPersistent = function (key, fadeMs) {
    var dur = Math.max(0, (fadeMs || 0) / 1000);
    if (dur <= 0.01) {
      this.removePersistent(key);
      return;
    }
    for (var i = 0; i < this.persistents.length; i++) {
      var pe = this.persistents[i];
      if (pe.key === key && pe.fadeOutDur === 0) {
        pe.fadeOutDur = dur;
        pe.fadeOutElapsed = 0;
      }
    }
  };

  /** 触发指定常驻特效的一次脉动反馈（如施法释放收束、阵盘反击激荡） */
  PixelStage.prototype.pulsePersistent = function (key, color, intensity) {
    for (var i = 0; i < this.persistents.length; i++) {
      var pe = this.persistents[i];
      if (pe.key === key && pe.inst && typeof pe.inst.pulse === 'function') {
        pe.inst.pulse(color, intensity);
      }
    }
  };

  PixelStage.prototype.hasPersistent = function (key) {
    for (var i = 0; i < this.persistents.length; i++) {
      if (this.persistents[i].key === key) return true;
    }
    return false;
  };

  PixelStage.prototype.removePersistent = function (key) {
    for (var i = this.persistents.length - 1; i >= 0; i--) {
      if (this.persistents[i].key === key) {
        this.persistents.splice(i, 1);
      }
    }
    if (this.active.length === 0 && this.persistents.length === 0 && this.shakeTimer <= 0) {
      this._goIdle();
    }
  };

  PixelStage.prototype.clearPersistents = function (prefix) {
    if (!prefix) {
      this.persistents.length = 0;
    } else {
      for (var i = this.persistents.length - 1; i >= 0; i--) {
        if (this.persistents[i].key.indexOf(prefix) === 0) {
          this.persistents.splice(i, 1);
        }
      }
    }
    if (this.active.length === 0 && this.persistents.length === 0 && this.shakeTimer <= 0) {
      this._goIdle();
    }
  };

  PixelStage.prototype._goIdle = function () {
    if (this.gFrame && this.sFrame) {
      clearFrame(this.gFrame);
      clearFrame(this.sFrame);
      this.gCtx.clearRect(0, 0, this.fbW, this.fbH);
      this.sCtx.clearRect(0, 0, this.fbW, this.fbH);
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.metrics.idle = true;
    this.metrics.activeCount = 0;
    this.metrics.persistentCount = 0;
    this.metrics.particleCount = 0;
    this.metrics.renderMs = 0;
    this.metrics.simMs = 0;
    this._emitMetrics(true);
  };

  PixelStage.prototype.clear = function (keepPersistents) {
    this.active.length = 0;
    if (!keepPersistents) this.persistents.length = 0;
    this.hitStopTimer = 0;
    this.shakeTimer = 0;
    if (!this.production && this.shellEl && this.shellEl.style) {
      this.shellEl.style.transform = '';
    }
    if (this.persistents.length === 0) {
      this._goIdle();
    }
  };

  PixelStage.prototype.dispose = function () {
    this.clear(false);
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    if (this.groundCanvas && this.groundCanvas.parentNode) {
      this.groundCanvas.parentNode.removeChild(this.groundCanvas);
    }
    if (this.skyCanvas && this.skyCanvas.parentNode) {
      this.skyCanvas.parentNode.removeChild(this.skyCanvas);
    }
  };

  PixelStage.prototype._ensureLoop = function () {
    if (this.rafId) return;
    this.lastTime = performance.now();
    this.metrics.idle = false;
    var self = this;
    function tick(now) {
      self._frame(now);
    }
    this.rafId = requestAnimationFrame(tick);
  };

  PixelStage.prototype._frame = function (now) {
    var rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // 统计 FPS
    this._fpsFrames++;
    this._fpsAcc += rawDt;
    if (this._fpsAcc >= 0.35) {
      this.metrics.fps = Math.round(this._fpsFrames / this._fpsAcc);
      this._fpsFrames = 0;
      this._fpsAcc = 0;
    }

    // 处理震屏（即使在顿帧中震屏仍轻微抖动以增强冲击力）
    if (this.shakeTimer > 0) {
      this.shakeTimer -= rawDt;
      if (this.shakeTimer <= 0) {
        this.shakeTimer = 0;
        this.shakeDur = 0;
        this.shakeAmp = 0;
        this.shellEl.style.transform = '';
      } else {
        var decay = this.shakeTimer / Math.max(0.001, this.shakeDur);
        var amp = this.shakeAmp * decay;
        var sx = Math.round((Math.sin(now * 0.085) * 0.7 + Math.cos(now * 0.143) * 0.3) * amp);
        var sy = Math.round((Math.cos(now * 0.097) * 0.7 + Math.sin(now * 0.161) * 0.3) * amp);
        this.shellEl.style.transform = 'translate3d(' + sx + 'px,' + sy + 'px,0)';
      }
    }

    // 处理顿帧 (Hit-Stop)
    var frozen = false;
    if (this.hitStopTimer > 0) {
      this.hitStopTimer -= rawDt;
      if (this.hitStopTimer < 0) this.hitStopTimer = 0;
      frozen = true;
    }

    var t0 = performance.now();
    var simDt = frozen ? 0 : rawDt * this.timeScale;
    var particlesTotal = 0;

    if (simDt > 0) {
      // 120Hz 固定子步更新，保障任意刷新率下物理一致
      var steps = Math.max(1, Math.min(6, Math.ceil(simDt * 120 - 1e-6)));
      var subDt = simDt / steps;
      for (var i = this.active.length - 1; i >= 0; i--) {
        var entry = this.active[i];
        entry.t += simDt;
        if (entry.inst.update) {
          for (var s = 0; s < steps; s++) entry.inst.update(subDt);
        }
        if (entry.t >= entry.duration || (entry.inst.done && entry.inst.done())) {
          this.active.splice(i, 1);
        }
      }
      for (var pi = this.persistents.length - 1; pi >= 0; pi--) {
        var pe = this.persistents[pi];
        pe.t += simDt;
        if (pe.inst.update) pe.inst.update(simDt);
        if (pe.fadeOutDur > 0) {
          pe.fadeOutElapsed += simDt;
          if (pe.fadeOutElapsed >= pe.fadeOutDur) {
            this.persistents.splice(pi, 1);
          }
        }
      }
    }
    var t1 = performance.now();

    // 全部结束后自动清屏休眠（0% CPU）
    if (this.active.length === 0 && this.persistents.length === 0 && this.shakeTimer <= 0) {
      this._goIdle();
      return;
    }

    // 渲染双层帧缓冲（先画常驻阵盘/Buff，再叠瞬时爆发技能确保爆发焦点醒目）
    clearFrame(this.gFrame);
    clearFrame(this.sFrame);
    var gp = this.gPainter, sp = this.sPainter;
    for (var pj = 0; pj < this.persistents.length; pj++) {
      var per = this.persistents[pj];
      var anc = per.env.resolveAnchor ? per.env.resolveAnchor() : null;
      if (!anc) continue;
      var fadeK = per.fadeOutDur > 0 ? clamp(1 - per.fadeOutElapsed / per.fadeOutDur) : 1;
      if (fadeK <= 0.01) continue;
      if (per.inst.countParticles) particlesTotal += per.inst.countParticles();
      if (per.inst.drawBack) {
        gp.reset();
        gp.place(0, 0, false, 0);
        gp.fade = fadeK;
        gp.layer = 'back';
        per.inst.drawBack(gp, per.t, anc);
      }
      if (per.inst.draw) {
        sp.reset();
        sp.place(0, 0, false, 0);
        sp.fade = fadeK;
        sp.layer = 'front';
        per.inst.draw(sp, per.t, anc);
      }
    }
    for (var j = 0; j < this.active.length; j++) {
      var e = this.active[j];
      if (e.inst.countParticles) particlesTotal += e.inst.countParticles();
      if (e.inst.drawBack) {
        gp.reset();
        gp.place(e.originX, e.originY, e.flip, 0);
        gp.layer = 'back';
        e.inst.drawBack(gp, e.t);
      }
      if (e.inst.draw) {
        sp.reset();
        sp.place(e.originX, e.originY, e.flip, 0);
        sp.layer = 'front';
        e.inst.draw(sp, e.t);
      }
    }

    compositeToBuffer(this.gFrame, this.gOut32, this.lightMultiplier);
    compositeToBuffer(this.sFrame, this.sOut32, this.lightMultiplier);
    this.gCtx.putImageData(this.gImg, 0, 0);
    this.sCtx.putImageData(this.sImg, 0, 0);

    var t2 = performance.now();
    this.metrics.simMs = t1 - t0;
    this.metrics.renderMs = t2 - t1;
    this.metrics.activeCount = this.active.length;
    this.metrics.persistentCount = this.persistents.length;
    this.metrics.particleCount = particlesTotal;
    this._emitMetrics(false);

    var self = this;
    this.rafId = requestAnimationFrame(function (ts) { self._frame(ts); });
  };

  PixelStage.prototype._emitMetrics = function (force) {
    if (!this.onStats) return;
    var now = performance.now();
    if (!force && now - this._lastStatEmit < 120) return;
    this._lastStatEmit = now;
    this.onStats(this.metrics);
  };

  // ================= 修仙符箓 / 八卦阵盘 / 状态像素徽记共用绘制原语 =================
  function drawTalismanPaper(p, cx, cy, w, h, rot, paperCol, borderCol, inkCol, glowCol, alpha) {
    if (alpha <= 0.02) return;
    var c = Math.cos(rot), s = Math.sin(rot);
    var hw = w * 0.5, hh = h * 0.5;
    var B = Math.hypot(hw, hh) + 2;
    p.shade(cx - B, cy - B, cx + B, cy + B, function (x, y, out) {
      var dx = x - cx, dy = y - cy;
      var lx = dx * c + dy * s, ly = -dx * s + dy * c;
      if (Math.abs(lx) > hw || Math.abs(ly) > hh) return;
      var edge = Math.abs(lx) > hw - 1.2 || Math.abs(ly) > hh - 1.2;
      if (edge) { out.c = borderCol; out.a = alpha; return; }
      // 精致像素朱砂道家符纹（顶敕横 + 中竖曲折符胆 + 底令点）
      var isInk =
        (Math.abs(ly + hh * 0.55) < 0.85 && Math.abs(lx) < hw * 0.62) ||
        (Math.abs(lx - Math.sin(ly * 0.65) * hw * 0.34) < 0.9 && Math.abs(ly) < hh * 0.45) ||
        (Math.abs(ly - hh * 0.55) < 0.85 && Math.abs(lx) < hw * 0.45);
      out.c = isInk ? inkCol : paperCol;
      out.a = alpha;
    });
    if (glowCol) p.glow(cx, cy, Math.max(w, h) * 1.45, glowCol, 0.42 * alpha);
  }

  function drawBaguaArray(p, cx, cy, rx, ry, rot, colMain, colBright, alpha, sides) {
    if (alpha <= 0.02 || rx < 4) return;
    var n = sides || 8;
    var prevX = 0, prevY = 0, inPrevX = 0, inPrevY = 0;
    for (var i = 0; i <= n; i++) {
      var a = rot + (i / n) * TAU;
      var ox = cx + Math.cos(a) * rx, oy = cy + Math.sin(a) * ry;
      var ix = cx + Math.cos(a) * rx * 0.68, iy = cy + Math.sin(a) * ry * 0.68;
      if (i > 0) {
        p.line(prevX, prevY, ox, oy, colBright, alpha * 0.92);
        p.line(inPrevX, inPrevY, ix, iy, colMain, alpha * 0.72);
      }
      if (i < n) {
        // 内外星芒连接与八卦短爻
        var mx = cx + Math.cos(a + TAU / (n * 2)) * rx * 0.84;
        var my = cy + Math.sin(a + TAU / (n * 2)) * ry * 0.84;
        p.dot(ox, oy, WHITE, alpha);
        p.dot(mx, my, colBright, alpha * 0.85);
        // 内多芒交错弦
        var a2 = rot + (((i + Math.floor(n / 2) - 1) % n) / n) * TAU;
        p.line(ix, iy, cx + Math.cos(a2) * rx * 0.68, cy + Math.sin(a2) * ry * 0.68, colMain, alpha * 0.35);
      }
      prevX = ox; prevY = oy; inPrevX = ix; inPrevY = iy;
    }
    p.glow(cx, cy, rx * 1.05, colMain, 0.24 * alpha);
  }

  function drawGlyphIcon(p, cx, cy, kind, size, colMain, colBright, alpha) {
    if (alpha <= 0.02) return;
    var s = size || 6;
    if (kind === 'thunder') {
      p.line(cx + s * 0.2, cy - s, cx - s * 0.35, cy, colBright, alpha);
      p.line(cx - s * 0.35, cy, cx + s * 0.3, cy, WHITE, alpha);
      p.line(cx + s * 0.3, cy, cx - s * 0.25, cy + s, colBright, alpha);
    } else if (kind === 'eye') {
      p.line(cx - s, cy, cx, cy - s * 0.55, colBright, alpha);
      p.line(cx, cy - s * 0.55, cx + s, cy, colBright, alpha);
      p.line(cx + s, cy, cx, cy + s * 0.55, colMain, alpha);
      p.line(cx, cy + s * 0.55, cx - s, cy, colMain, alpha);
      p.circle(cx, cy, Math.max(1.2, s * 0.28), WHITE, alpha);
    } else if (kind === 'clock') {
      p.ring(cx, cy, s, 1.3, colBright, alpha);
      p.line(cx, cy, cx, cy - s * 0.62, WHITE, alpha);
      p.line(cx, cy, cx + s * 0.48, cy + s * 0.15, colMain, alpha);
    } else if (kind === 'shield') {
      p.line(cx - s * 0.7, cy - s * 0.6, cx + s * 0.7, cy - s * 0.6, colBright, alpha);
      p.line(cx - s * 0.7, cy - s * 0.6, cx - s * 0.55, cy + s * 0.25, colMain, alpha);
      p.line(cx + s * 0.7, cy - s * 0.6, cx + s * 0.55, cy + s * 0.25, colMain, alpha);
      p.line(cx - s * 0.55, cy + s * 0.25, cx, cy + s * 0.85, colBright, alpha);
      p.line(cx + s * 0.55, cy + s * 0.25, cx, cy + s * 0.85, colBright, alpha);
    } else if (kind === 'sword') {
      p.line(cx, cy - s, cx, cy + s * 0.75, WHITE, alpha);
      p.line(cx - s * 0.45, cy + s * 0.2, cx + s * 0.45, cy + s * 0.2, colBright, alpha);
    } else if (kind === 'crack') {
      p.line(cx - s * 0.7, cy - s * 0.7, cx + s * 0.7, cy + s * 0.7, colBright, alpha);
      p.line(cx + s * 0.7, cy - s * 0.7, cx - s * 0.7, cy + s * 0.7, colMain, alpha);
    } else if (kind === 'plus') {
      p.line(cx - s * 0.65, cy, cx + s * 0.65, cy, colBright, alpha);
      p.line(cx, cy - s * 0.65, cx, cy + s * 0.65, WHITE, alpha);
    } else {
      // 默认菱形道印
      p.line(cx, cy - s, cx + s * 0.7, cy, colBright, alpha);
      p.line(cx + s * 0.7, cy, cx, cy + s, colMain, alpha);
      p.line(cx, cy + s, cx - s * 0.7, cy, colMain, alpha);
      p.line(cx - s * 0.7, cy, cx, cy - s, colBright, alpha);
    }
  }

  var PHYSICAL_BUILTIN = { 'ability.heavy-slash': 1, 'ability.heavy-clouds': 1, 'ability.star-piercer': 1 };

  // ================= 全局导出 =================
  var VFX2 = {
    TAU: TAU,
    GRAVITY: GRAVITY,
    clamp: clamp,
    lerp: lerp,
    invLerp: invLerp,
    remap: remap,
    fract: fract,
    wrap: wrap,
    seg: seg,
    smooth: smooth,
    bump: bump,
    dist: dist,
    ease: ease,
    hash: hash,
    rand: rand,
    Rng: Rng,
    rng: rng,
    noise: noise,
    noise2: noise2,
    fbm: fbm,
    pnoise: pnoise,
    rgb: rgb,
    red: red,
    green: green,
    blue: blue,
    hex: hex,
    mix: mix,
    scale: scale,
    ramp: ramp,
    fit: fit,
    WHITE: WHITE,
    BLACK: BLACK,
    PAL: PAL,
    FIRE_RAMP: FIRE_RAMP,
    SMOKE_RAMP: SMOKE_RAMP,
    HOT_SPARKS: HOT_SPARKS,
    PLASMA_SPARKS: PLASMA_SPARKS,
    SOOT: SOOT,
    SOOT2: SOOT2,
    P: P,
    PF: PF,
    B: B,
    Particles: Particles,
    Bits: Bits,
    Lights: Lights,
    Blazes: Blazes,
    sparkle: sparkle,
    flare: flare,
    band: band,
    crystal: crystal,
    zigzag: zigzag,
    strokeBolt: strokeBolt,
    crackleBolt: crackleBolt,
    scorchFloor: scorchFloor,
    heatColor: heatColor,
    unlight: unlight,
    halo: halo,
    ringFast: ringFast,
    ringLight: ringLight,
    stoneShape: stoneShape,
    drawRock: drawRock,
    spikeLook: spikeLook,
    spikeCrack: spikeCrack,
    floorCrack: floorCrack,
    drawSpike: drawSpike,
    waterBead: waterBead,
    WaterDrops: WaterDrops,
    WaterRipples: WaterRipples,
    WaterMist: WaterMist,
    waterBillow: waterBillow,
    FLAME_LAYERS: FLAME_LAYERS,
    FLAME_BACK_LAYERS: FLAME_BACK_LAYERS,
    flameTongue: flameTongue,
    drawFlame: drawFlame,
    drawTaijiDisc: drawTaijiDisc,
    drawPixelLotus: drawPixelLotus,
    drawPixelSword: drawPixelSword,
    drawPixelChain: drawPixelChain,
    firePuff: firePuff,
    floorLight: floorLight,
    drawTalismanPaper: drawTalismanPaper,
    drawBaguaArray: drawBaguaArray,
    drawGlyphIcon: drawGlyphIcon,
    PixelStage: PixelStage,
    effects: [],
    byId: Object.create(null),
    aliases: Object.create(null),
    registerAlias: function (aliasId, targetId) {
      if (aliasId && targetId) this.aliases[aliasId] = targetId;
    },
    resolve: function (id) {
      if (!id) return null;
      if (this.byId[id]) return this.byId[id];
      var target = this.aliases[id];
      return target ? (this.byId[target] || null) : null;
    },
    register: function (def) {
      if (!def.category) {
        if (PHYSICAL_BUILTIN[def.id]) def.category = 'physical';
        else if (def.id.indexOf('tribulation.') === 0) def.category = 'tribulation';
        else if (def.id.indexOf('buff.') === 0) def.category = 'buff';
        else if (def.id.indexOf('item.') === 0 && def.id.indexOf('talisman') !== -1) def.category = 'talisman';
        else if (def.id.indexOf('item.') === 0 && def.id.indexOf('formation') !== -1) def.category = 'formation';
        else if (def.id.indexOf('item.') === 0) def.category = 'pill';
        else if (def.id.indexOf('feedback.') === 0 || def.id.indexOf('monster.') === 0 || def.id.indexOf('trait.') === 0 || def.id.indexOf('basic.') === 0) def.category = 'feedback';
        else def.category = 'spell';
      }
      if (this.byId[def.id]) {
        for (var i = 0; i < this.effects.length; i++) {
          if (this.effects[i].id === def.id) {
            this.effects[i] = def;
            break;
          }
        }
      } else {
        this.effects.push(def);
      }
      this.byId[def.id] = def;
    },
  };

  global.DaoHuaPixelFX = VFX2;
})(window);
