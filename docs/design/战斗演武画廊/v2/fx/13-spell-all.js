/**
 * 13 · 内功法术全集（S 级像素体渲染重铸版 · 全员 <= 0.60s）
 * 严格对照 config/game-data/abilities/spell_abilities.json 真实机制与文案逐招定制：
 * 掌心雷 · 雷光引 · 破阵子 · 甘露 · 跃迁 · 灼心 · 山鬼谣 · 浣溪沙 · 惊蛰 · 雷劫(T5) · 狱火之王(T5) · 双极转换·阴/阳(T5)
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, PF = FX.PF, Rng = FX.Rng;
  var WaterDrops = FX.WaterDrops, WaterRipples = FX.WaterRipples;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, crackleBolt = FX.crackleBolt;
  var drawFlame = FX.drawFlame, drawBaguaArray = FX.drawBaguaArray, scorchFloor = FX.scorchFloor, unlight = FX.unlight;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  // =========================================================================
  // 共享 S 级像素体渲染器（太极双鱼、仙莲、战旗、电龙、空间星门、魔翼）
  // =========================================================================

  /** 像素着色器绘制真实几何旋转「太极双鱼阴阳大圆盘」 */
  function drawTaijiDisc(p, cx, cy, r, rot, lightCol, darkCol, rimCol, alpha) {
    if (alpha <= 0.02 || r < 4) return;
    var r2 = r * r, cosR = Math.cos(-rot), sinR = Math.sin(-rot);
    var halfR = r * 0.5, hr2 = halfR * halfR, eyeR2 = (r * 0.145) * (r * 0.145);
    var pad = Math.ceil(r + 2);
    p.shade(cx - pad, cy - pad, cx + pad, cy + pad, function (x, y, o) {
      var dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
      if (d2 > (r + 1.4) * (r + 1.4)) return;
      // 外圈金边
      if (d2 >= (r - 1.3) * (r - 1.3)) {
        o.c = rimCol; o.a = alpha;
        return;
      }
      var rx = dx * cosR - dy * sinR;
      var ry = dx * sinR + dy * cosR;
      var isLight = rx >= 0;
      // 上半小圆（轻侧凸入暗侧）与下半小圆（暗侧凸入轻侧）
      var du2 = rx * rx + (ry + halfR) * (ry + halfR);
      var dd2 = rx * rx + (ry - halfR) * (ry - halfR);
      if (du2 <= hr2) isLight = true;
      if (dd2 <= hr2) isLight = false;
      // 两仪鱼眼
      var isEye = false;
      if (du2 <= eyeR2) { isLight = false; isEye = true; }
      else if (dd2 <= eyeR2) { isLight = true; isEye = true; }
      var col = isLight ? lightCol : darkCol;
      if (isEye) { o.c = isLight ? WHITE : darkCol; o.a = alpha; }
      else { o.c = col; o.a = alpha * (isLight ? 0.94 : 0.88); }
    });
  }

  /** 像素体渲染多瓣立体仙莲（支持碧玉莲、噬心妖莲等任意配色） */
  function drawPixelLotus(p, cx, cy, rx, ry, petals, rot, pal, alpha, openK) {
    if (alpha <= 0.02 || rx < 3) return;
    var ok = clamp(openK == null ? 1 : openK);
    var curRx = rx * (0.35 + 0.65 * ok), curRy = ry * (0.45 + 0.55 * ok);
    // 外层花瓣（多边形弧瓣）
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
      ], i % 2 === 0 ? pal[2] : pal[3], alpha * 0.88);
      p.line(cx, cy, tipX, tipY, pal[pal.length - 1], alpha * 0.55);
    }
    // 莲芯明珠
    p.disc(cx, cy - 1, Math.max(2, curRx * 0.22), WHITE, alpha * 0.9);
    p.glow(cx, cy - 1, curRx * 1.15, pal[3], 0.36 * alpha);
  }

  /** 像素实体「迎风飘扬的古战旗」（用于破阵子） */
  function drawWarBanner(p, bx, footY, h, wavePhase, pal, alpha) {
    if (alpha <= 0.02 || h < 10) return;
    var topY = footY - h;
    // 玄铁枪杆 + 矛尖
    p.beam(bx, footY, bx, topY - 4, 1.5, pal[1], alpha);
    p.line(bx, topY - 8, bx, topY - 3, WHITE, alpha);
    p.px(bx - 1, topY - 5, pal[3], alpha);
    p.px(bx + 1, topY - 5, pal[3], alpha);
    // 飘动锯齿战旗旗面（分 6 列按波浪偏移渲染，呈立体褶皱感）
    var fw = h * 0.54, fh = h * 0.42;
    for (var col = 0; col < 7; col++) {
      var u = col / 6;
      var fx = bx + 1.5 + u * fw;
      var wy = Math.sin(wavePhase - u * 4.2) * (2.6 * u);
      var y0 = topY + 1 + wy + u * 2.2;
      var y1 = topY + fh * (1 - u * 0.26) + wy;
      var c = col % 2 === 0 ? pal[2] : pal[3];
      p.beam(fx, y0, fx, y1, 1.6, c, alpha * (0.94 - u * 0.16));
      p.px(fx, y0, WHITE, alpha * 0.8);
      p.px(fx, y1, pal[4], alpha * 0.75);
    }
  }

  /** 像素实体「苍冥电龙」（带双角龙头、电须与蜿蜒鳞身） */
  function drawLightningDragon(p, sx, sy, ex, ey, prog, phase, pal, alpha, scale) {
    if (alpha <= 0.02) return;
    var segs = 14, dx = ex - sx, dy = ey - sy, len = Math.max(1, Math.hypot(dx, dy));
    var nx = -dy / len, ny = dx / len;
    var headT = clamp(prog), tailT = clamp(prog - 0.72);
    var prev = null, hx = sx, hy = sy;
    for (var i = 0; i <= segs; i++) {
      var u = tailT + (headT - tailT) * (i / segs);
      var wave = Math.sin(u * 13 - phase) * (8.5 * scale) * Math.sin(u * Math.PI);
      var px = sx + dx * u + nx * wave, py = sy + dy * u + ny * wave;
      if (prev) {
        var frac = i / segs;
        var w = (1.4 + Math.sin(frac * Math.PI) * 3.8) * scale;
        p.beam(prev[0], prev[1], px, py, w, function (uu, vv) { return vv < 0.42 ? WHITE : (frac > 0.65 ? pal[4] : pal[2]); }, alpha);
        if (i % 3 === 0) {
          // 龙鳞电刺
          p.line(px, py, px + nx * 6 * scale * (i % 2 ? 1 : -1), py + ny * 6 * scale * (i % 2 ? 1 : -1), pal[3], alpha * 0.8);
        }
      }
      prev = [px, py]; hx = px; hy = py;
    }
    // 像素龙头（菱形颌 + 双角 + 亮白龙睛 + 两条飘扬电须）
    var ang = Math.atan2(dy, dx), ca = Math.cos(ang), sa = Math.sin(ang);
    var pnx = -sa, pny = ca;
    p.poly([
      [hx + ca * 7 * scale, hy + sa * 7 * scale],
      [hx - ca * 3 * scale + pnx * 5 * scale, hy - sa * 3 * scale + pny * 5 * scale],
      [hx - ca * 6 * scale, hy - sa * 6 * scale],
      [hx - ca * 3 * scale - pnx * 5 * scale, hy - sa * 3 * scale - pny * 5 * scale],
    ], pal[3], alpha);
    p.disc(hx + ca * 2 * scale, hy + sa * 2 * scale, 2.5 * scale, WHITE, alpha);
    // 龙角与电须
    for (var s = -1; s <= 1; s += 2) {
      p.line(hx - ca * 2 * scale + pnx * s * 3 * scale, hy - sa * 2 * scale + pny * s * 3 * scale,
        hx - ca * 10 * scale + pnx * s * 8 * scale, hy - sa * 10 * scale + pny * s * 8 * scale, WHITE, alpha * 0.9);
      p.line(hx + ca * 3 * scale + pnx * s * 2 * scale, hy + sa * 3 * scale + pny * s * 2 * scale,
        hx + ca * 1 * scale + pnx * s * 9 * scale, hy + sa * 1 * scale + pny * s * 9 * scale, pal[4], alpha * 0.8);
    }
  }

  /** 像素实体「五指推雷掌印」（用于掌心雷起手） */
  function drawThunderPalm(p, cx, cy, r, facing, pal, alpha) {
    if (alpha <= 0.02) return;
    p.disc(cx, cy, r * 0.62, pal[4], alpha * 0.85);
    p.disc(cx, cy, r * 0.34, WHITE, alpha);
    for (var f = -2; f <= 2; f++) {
      var a = (facing >= 0 ? 0 : Math.PI) + f * 0.28;
      var fx = cx + Math.cos(a) * r * (1.35 - Math.abs(f) * 0.12);
      var fy = cy + Math.sin(a) * r * (1.35 - Math.abs(f) * 0.12);
      p.beam(cx + Math.cos(a) * r * 0.4, cy + Math.sin(a) * r * 0.4, fx, fy, 1.8, f === 0 ? WHITE : pal[3], alpha * 0.9);
    }
  }

  /** 像素实体「炼狱炽焰魔翼」（体渲染羽片轮廓 + 火焰层次，彻底淘汰直线！） */
  function drawInfernoWings(p, cx, cy, span, spread, flap, pal, alpha) {
    if (alpha <= 0.02 || spread <= 0.04) return;
    var wSpan = span * spread;
    for (var side = -1; side <= 1; side += 2) {
      // 主翼骨拱弧
      var bx0 = cx + side * 4, by0 = cy - 2;
      var bx1 = cx + side * (wSpan * 0.56), by1 = cy - wSpan * 0.44 * flap;
      var bx2 = cx + side * wSpan, by2 = cy - wSpan * 0.18 * flap;
      // 4 片交叠的锯齿烈焰羽片（实心多边形 + 炽热亮边）
      for (var f = 0; f < 4; f++) {
        var u = f / 3;
        var rootX = bx0 + (bx1 - bx0) * (0.25 + u * 0.65);
        var rootY = by0 + (by1 - by0) * (0.25 + u * 0.65);
        var tipX = cx + side * wSpan * (0.58 + u * 0.48);
        var tipY = cy + (-0.52 + u * 0.34) * wSpan * flap + (f === 0 ? -4 : f * 5);
        var midX = (rootX + tipX) * 0.5 + side * 4;
        var midY = (rootY + tipY) * 0.5 - 5 + f * 2;
        p.poly([
          [rootX, rootY],
          [midX, midY - 4],
          [tipX, tipY],
          [midX - side * 4, midY + 7],
        ], f < 2 ? pal[3] : pal[2], alpha * (0.9 - f * 0.08));
        p.line(rootX, rootY, tipX, tipY, f < 2 ? pal[6] : pal[4], alpha * 0.9);
      }
      // 炽金翼骨主梁
      p.beam(bx0, by0, bx1, by1, 2.8, pal[5], alpha);
      p.beam(bx1, by1, bx2, by2, 2.2, pal[6], alpha * 0.9);
    }
  }

  /** 像素实体「炼狱君王三尖火焰皇冠」 */
  function drawInfernoCrown(p, cx, cy, s, pal, alpha, t) {
    if (alpha <= 0.02) return;
    p.poly([
      [cx - 11 * s, cy + 1],
      [cx - 13 * s, cy - 8 * s],
      [cx - 6 * s, cy - 3 * s],
      [cx, cy - 13 * s],
      [cx + 6 * s, cy - 3 * s],
      [cx + 13 * s, cy - 8 * s],
      [cx + 11 * s, cy + 1],
    ], pal[4], alpha);
    // 冠底金箍与中心红焰宝珠
    p.beam(cx - 11 * s, cy + 1, cx + 11 * s, cy + 1, 2.2 * s, pal[6], alpha);
    p.disc(cx, cy - 3.5 * s, 2.2 * s, WHITE, alpha);
    // 冠顶跃动真火舌
    drawFlame(p, cx, cy - 12 * s, 3.2 * s, 9 * s, pal, t * 14, alpha * 0.9, 1);
  }

  /** 像素实体「青鸾灵鸟剪影」（用于山鬼谣掠阵） */
  function drawSpiritBird(p, x, y, dir, flap, pal, alpha, s) {
    if (alpha <= 0.02) return;
    var wy = Math.sin(flap) * 8 * s;
    // 流线身躯与尾羽
    p.poly([
      [x + dir * 8 * s, y],
      [x, y - 2.5 * s],
      [x - dir * 10 * s, y + 1 * s],
      [x, y + 2.5 * s],
    ], WHITE, alpha);
    // 上下双翼
    p.poly([
      [x + dir * 2 * s, y - 1 * s],
      [x - dir * 4 * s, y - 9 * s + wy],
      [x - dir * 7 * s, y - 2 * s + wy * 0.5],
    ], pal[3], alpha * 0.9);
    p.poly([
      [x + dir * 1 * s, y + 1 * s],
      [x - dir * 5 * s, y + 8 * s - wy],
      [x - dir * 7 * s, y + 2 * s - wy * 0.5],
    ], pal[2], alpha * 0.82);
    // 长尾光羽
    p.line(x - dir * 8 * s, y, x - dir * 18 * s, y - 3 * s - wy * 0.3, pal[3], alpha * 0.78);
    p.line(x - dir * 8 * s, y + 1, x - dir * 16 * s, y + 4 * s + wy * 0.3, pal[2], alpha * 0.65);
  }

  // =========================================================================
  // 1. 掌心雷（袖中掌起一声雷 · 五指推雷掌印 + 三股绞合电龙链 + 电浆球核爆）
  // =========================================================================
  FX.register({
    id: 'ability.palm-lightning',
    category: 'spell',
    name: '掌心雷',
    subtitle: '木雷一阶 · 推掌聚雷三链齐轰',
    element: 'wood',
    elementLabel: '青木雷',
    targetMode: 'single',
    glyph: '掌',
    accent: '#5be4a8',
    tags: ['五指推雷掌印', '三股绞合雷链', '电浆冲击球'],
    desc: '袖中掌起一声雷：掌前骤凝亮青电浆球与五指雷印，推掌爆射出三股绞合高压青雷与飞窜电核轰裂主目标！',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#042f2e', '#0d9488', '#10b981', '#5eead4', '#fef08a', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var facing = u.x >= o.x ? 1 : -1;
      var bolt1 = zigzag(R, o.frontX, o.y, u.x, u.y, 0.18, 0.36);
      var bolt2 = zigzag(R, o.frontX, o.y - 4 * sK, u.x, u.y + 3 * sK, 0.32, 0.44);
      var bolt3 = zigzag(R, o.frontX, o.y + 4 * sK, u.x, u.y - 3 * sK, 0.34, 0.46);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.09) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.026, shake: 0.16, amp: 4.0, targetIds: [u.id], skin: 'lightning', damage: Math.round(215 + R.range(-15, 25)), badge: '掌心雷' });
            lights.add(u.x, u.y, 68 * sK, C[3], 0.95, 0.28);
            for (var i = 0; i < 66; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 330) * sK;
              ps.spawn(i % 4 === 0 ? P.STREAK : P.SPARK, u.x + R.range(-5, 5), u.y + R.range(-5, 5), Math.cos(a) * sp, Math.sin(a) * sp - 35, R.range(0.14, 0.34), R.pick([WHITE, C[4], C[3]]));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.09) {
            var age = t - 0.09, fk = 1 - clamp(age / 0.42);
            scorchFloor(p, u.x, u.footY, 26 * sK, 1 - clamp(age / 0.38), fk * 0.85, 4);
            band(p, u.x, u.footY, (8 + 30 * ease.outCubic(clamp(age / 0.36))) * sK, 0.22, 4.2 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, age < 0.08);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 起手五指推雷掌印
          if (t < 0.24) {
            var pk = 1 - smooth(0.12, 0.24, t);
            var px = o.frontX + facing * 6 * sK * ease.outQuad(clamp(t / 0.12));
            drawThunderPalm(p, px, o.y, (8 + 5 * ease.outBack(clamp(t / 0.09))) * sK, facing, C, pk);
            p.glow(px, o.y, 26 * sK, C[3], 0.45 * pk);
          }
          // 疾射电浆弹头（0.05 ~ 0.13）
          if (t >= 0.04 && t < 0.14) {
            var pr = ease.outQuad(clamp((t - 0.04) / 0.07));
            var bx = o.frontX + (u.x - o.frontX) * pr, by = o.y + (u.y - o.y) * pr;
            p.disc(bx, by, 7.5 * sK, C[3], 0.9);
            p.disc(bx, by, 4.2 * sK, WHITE, 1);
            p.glow(bx, by, 26 * sK, C[4], 0.65);
          }
          // 三股绞合高压雷链 + 命中双层电球
          if (t >= 0.07 && t < 0.44) {
            var age = t - 0.07, fk = 1 - age / 0.37;
            strokeBolt(p, bolt1, 3.8 * fk * sK, C, fk);
            crackleBolt(p, bolt2, fk * 0.92, C, 0.42);
            crackleBolt(p, bolt3, fk * 0.78, C, 0.34);
            if (age < 0.2) {
              var bk = 1 - age / 0.2;
              p.ring(u.x, u.y, (8 + 26 * ease.outCubic(1 - bk)) * sK, 3.6 * bk, C[3], bk);
              p.disc(u.x, u.y, 11 * sK * bk, WHITE, bk * 0.85);
              flare(p, u.x, u.y, 32 * sK * bk, bk, C);
            }
          }
          if (t >= 0.09) {
            var age2 = t - 0.09, fk2 = 1 - clamp(age2 / 0.36);
            band(p, u.x, u.footY, (8 + 30 * ease.outCubic(clamp(age2 / 0.36))) * sK, 0.22, 4.2 * fk2, fk2, C, function (g) { return Math.sin(g) >= 0; }, age2 < 0.08);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 2. 雷光引（九霄雷落万钧天威 · 翻滚雷云旋涡 + 双螺旋白金天雷巨柱 + 焦土地裂）
  // =========================================================================
  FX.register({
    id: 'ability.lightning-attraction',
    category: 'spell',
    name: '雷光引',
    subtitle: '木雷二阶 · 劫云旋涡双螺旋天雷',
    element: 'wood',
    elementLabel: '雷光引',
    targetMode: 'single',
    glyph: '引',
    accent: '#38bdf8',
    tags: ['天穹雷云旋涡', '双螺旋白金巨柱', '裂地雷坑'],
    desc: '九霄雷落万钧天威：导雷金丝直入穹顶搅动翻滚青蓝雷云，轰然劈落双螺旋绞合的白金天雷巨柱与枝状分叉电蛇！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#082f49', '#0369a1', '#0ea5e9', '#7dd3fc', '#fef08a', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var topY = Math.max(6, u.headY - 76 * sK);
      var guideBolt = zigzag(R, o.frontX, o.y - 4, u.x, topY + 6, 0.24, 0.36);
      var b1 = zigzag(R, u.x, topY, u.x, u.footY, 0.16, 0.34);
      var b2 = zigzag(R, u.x - 14 * sK, topY + 4, u.x + 10 * sK, u.footY, 0.28, 0.44);
      var b3 = zigzag(R, u.x + 14 * sK, topY + 4, u.x - 10 * sK, u.footY, 0.28, 0.44);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.11) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.036, shake: 0.24, amp: 5.8, targetIds: [u.id], skin: 'lightning', damage: Math.round(420 + R.range(-20, 40)), crit: true, badge: '雷光引' });
            lights.add(u.x, u.y, 82 * sK, C[2], 1.0, 0.3);
            for (var i = 0; i < 82; i++) {
              var a = R.range(0, TAU), sp = R.range(110, 380) * sK;
              ps.spawn(i % 5 === 0 ? P.DEBRIS : P.SPARK, u.x + R.range(-8, 8), u.footY - R.range(2, 26), Math.cos(a) * sp, Math.sin(a) * sp - 70, R.range(0.16, 0.38), R.pick([WHITE, C[4], C[3]]), R.range(1.2, 2.5));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 顶部翻滚的青蓝雷云旋涡团
          var ck = smooth(0, 0.08, t) * (1 - smooth(0.38, 0.56, t));
          if (ck > 0.02) {
            for (var k = -2; k <= 2; k++) {
              var cx = u.x + k * 14 * sK, cy = topY + Math.abs(k) * 2.5;
              var cr = (15 - Math.abs(k) * 2.5) * sK;
              p.disc(cx, cy, cr, k === 0 ? C[1] : C[0], 0.85 * ck);
            }
            drawBaguaArray(p, u.x, topY + 5, 24 * sK, 6.5 * sK, t * 7, C[3], WHITE, ck * 0.85, 6);
          }
          if (t >= 0.11) {
            var age = t - 0.11, u2 = clamp(age / 0.38), fk = 1 - u2;
            scorchFloor(p, u.x, u.footY, 40 * sK, 1 - u2, fk, 6);
            band(p, u.x, u.footY, (10 + 46 * ease.outCubic(u2)) * sK, 0.22, 5.2 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, u2 < 0.24);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 指尖引雷金丝导通云眼
          if (t < 0.15) {
            var gk = 1 - smooth(0.09, 0.15, t);
            crackleBolt(p, guideBolt, gk, C, 0.45);
          }
          if (t >= 0.11 && t < 0.5) {
            var age = t - 0.11, fk = 1 - age / 0.39;
            // 核心实心白金巨柱 + 绕柱双螺旋电链
            if (age < 0.18) {
              var bk = 1 - age / 0.18;
              var w = (15 * bk + 2) * sK;
              p.beam(u.x, topY, u.x, u.footY, w, function (uu, vv) { return vv < 0.48 ? WHITE : (vv < 0.78 ? C[4] : C[2]); }, bk);
              for (var s = 0; s < 2; s++) {
                var prev = null;
                for (var j = 0; j <= 12; j++) {
                  var q = j / 12, ang = q * Math.PI * 5 - t * 24 + s * Math.PI;
                  var hx = u.x + Math.cos(ang) * (11 * sK * bk + 3), hy = topY + (u.footY - topY) * q;
                  if (prev) p.line(prev[0], prev[1], hx, hy, s === 0 ? WHITE : C[3], bk * 0.95);
                  prev = [hx, hy];
                }
              }
            }
            strokeBolt(p, b1, 4.0 * fk * sK, C, fk);
            crackleBolt(p, b2, fk * 0.85, C, 0.36);
            crackleBolt(p, b3, fk * 0.78, C, 0.32);
            band(p, u.x, u.footY, (10 + 46 * ease.outCubic(clamp(age / 0.38))) * sK, 0.22, 5.2 * fk, fk, C, function (g) { return Math.sin(g) >= 0; }, age < 0.08);
            if (age < 0.16) flare(p, u.x, u.y, 38 * sK * (1 - age / 0.16), 1 - age / 0.16, C);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 3. 破阵子（一曲破阵壮军威 · 全队迎风飘扬赤金战旗 + 三重锯齿金戈声浪）
  // =========================================================================
  FX.register({
    id: 'ability.pozhen-melody',
    category: 'spell',
    name: '破阵子',
    subtitle: '战歌音律 · 赤金战旗军威浩荡',
    element: 'none',
    elementLabel: '金戈战歌',
    targetMode: 'allAllies',
    glyph: '阵',
    accent: '#fbbf24',
    tags: ['实体飘扬赤金战旗', '锯齿战鼓音波墙', '全队铁血增伤'],
    desc: '一曲破阵壮军威：炽金战鼓音浪震荡全军，每位友军身侧拔地而起迎风猎猎作响的赤金破阵战旗！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#3b0a0a', '#b91c1c', '#ea580c', '#f59e0b', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, allT = env.targets.length ? env.targets : [o], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var maxR = Math.max(46 * sK, Math.hypot(tb.halfW, tb.halfH) + 20 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, G[4], G[3], G[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: allT.map(function (u) { return u.id; }), skin: 'gold', badge: '破阵子 · 军威↑' });
            for (var i = 0; i < 74; i++) {
              var h = allT[i % allT.length];
              ps.spawn(i % 2 ? P.STAR : P.STREAK, h.x + R.range(-20, 20) * sK, h.footY - R.range(4, 24), R.range(-30, 30), -R.range(65, 195) * sK, R.range(0.18, 0.4), R.pick([WHITE, G[4], G[3], G[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          for (var i = 0; i < allT.length; i++) {
            var h = allT[i];
            drawBaguaArray(p, h.x, h.footY, 24 * sK, 6.5 * sK, t * 5.5, G[2], G[4], fk * 0.9, 6);
            // 每位友军身侧拔地竖起实体赤金战旗
            var rise = ease.outBack(clamp((t - 0.05) / 0.14));
            if (rise > 0.02) {
              drawWarBanner(p, h.x - 14 * sK, h.footY, 44 * sK * rise, t * 22 + i * 1.4, G, fk);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 三重锯齿金戈战鼓声浪横扫全阵
          for (var r = 0; r < 3; r++) {
            var ru = clamp((t - r * 0.075) / 0.36);
            if (ru <= 0 || ru >= 1) continue;
            var rad = (10 + maxR * ease.outCubic(ru)) * sK;
            var segs = 28, prev = null, fk = 1 - ru;
            for (var s = 0; s <= segs; s++) {
              var a = (s / segs) * TAU;
              var rr = rad + Math.sin(a * 12 + t * 18) * (3.2 * sK * fk);
              var px = tb.cx + Math.cos(a) * rr, py = tb.cy + Math.sin(a) * rr * 0.72;
              if (prev) p.line(prev[0], prev[1], px, py, r === 0 ? WHITE : (r === 1 ? G[4] : G[2]), fk);
              prev = [px, py];
            }
          }
          // 中心战鼓金辉脉冲
          if (t < 0.24) flare(p, o.x, o.headY - 8 * sK, 26 * sK * (1 - t / 0.24), 1 - t / 0.24, G);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 4. 甘露（天降甘露润物无声 · 多层碧玉祥云 + 悬空大滴灵露 + 物理雨涟漪 + 盛开玉莲）
  // =========================================================================
  FX.register({
    id: 'ability.ganlu',
    category: 'spell',
    name: '甘露',
    subtitle: '玄水一阶 · 祥云灵露碧玉莲台',
    element: 'water',
    elementLabel: '玄水疗愈',
    targetMode: 'singleAlly',
    glyph: '露',
    accent: '#38bdf8',
    tags: ['多层青玉祥云', '悬空灵露晶珠', '脚下玉莲盛放'],
    desc: '天降甘露润物无声：友方主目标顶悬多层青玉祥云，凝结大颗晶莹灵露与细密甘露雨，落地绽放碧玉莲台与水纹涟漪！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#083344', '#0284c7', '#22d3ee', '#67e8f9', '#a7f3d0', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget || o, sK = env.isPortrait ? 0.88 : 1.08;
      var cloudY = Math.max(8, u.headY - 28 * sK);
      var drops = new WaterDrops({ sy: 0.24, g: 560, onLand: function (d) { rings.add(d.x, d.z, 1, 11 * sK, 0.24, { n: 2, k: 0.95, hot: 0.05 }); } });
      var rings = new WaterRipples({ sy: 0.24 });
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[3]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + drops.list.length; },
        update: function (dt) {
          t += dt;
          if (t < 0.36 && R.chance(180 * dt)) {
            drops.add({ x: u.x + R.range(-22, 22) * sK, z: u.footY / 0.24, h: (u.footY - cloudY) * R.range(0.75, 1.0), vx: R.range(-10, 10), vz: R.range(-8, 8), vh: -R.range(110, 195), s: R.chance(0.45) ? 2 : 1, life: 0.34 });
          }
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [u.id], skin: 'heal', heal: Math.round(290 + R.range(-15, 25)), badge: '甘露润泽' });
            for (var i = 0; i < 48; i++) {
              ps.spawn(P.STAR, u.x + R.range(-22, 22) * sK, u.footY - R.range(2, 36) * sK, R.range(-24, 24), -R.range(35, 110), R.range(0.2, 0.38), R.pick([WHITE, C[4], C[3]]), R.range(0.9, 2.2));
            }
          }
          drops.update(dt); rings.update(dt); ps.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.08, t) * (1 - smooth(0.38, 0.57, t));
          if (ck > 0.02) {
            // 多层立体青玉祥云
            p.disc(u.x, cloudY - 3 * sK, 14 * sK, C[1], 0.85 * ck);
            p.disc(u.x - 13 * sK, cloudY + 2 * sK, 11 * sK, C[2], 0.8 * ck);
            p.disc(u.x + 13 * sK, cloudY + 2 * sK, 11 * sK, C[2], 0.8 * ck);
            p.disc(u.x - 5 * sK, cloudY + 1 * sK, 9 * sK, C[3], 0.72 * ck);
            p.disc(u.x + 6 * sK, cloudY + 1 * sK, 8 * sK, C[4], 0.65 * ck);
            p.glow(u.x, cloudY + 4, 34 * sK, C[3], 0.42 * ck);
          }
          // 脚下盛开的碧玉仙莲
          if (t >= 0.1) {
            var lk = 1 - smooth(0.36, 0.58, t);
            var openK = ease.outBack(clamp((t - 0.1) / 0.16));
            drawPixelLotus(p, u.x, u.footY - 2, 24 * sK, 9 * sK, 8, t * 1.4, C, lk, openK);
          }
          rings.draw(p, C, -1); drops.draw(p, C, 'back');
        },
        draw: function (p) {
          // 3 颗垂落的大号像素泪滴形灵露晶珠
          for (var d = 0; d < 3; d++) {
            var dt0 = 0.06 + d * 0.08, du = clamp((t - dt0) / 0.22);
            if (du <= 0 || du >= 1) continue;
            var dx = u.x + (d - 1) * 11 * sK;
            var dy = cloudY + 8 * sK + (u.footY - cloudY - 12 * sK) * ease.inQuad(du);
            p.poly([[dx, dy - 6 * sK], [dx + 3.5 * sK, dy], [dx, dy + 3.5 * sK], [dx - 3.5 * sK, dy]], C[3], 1 - du * 0.3);
            p.px(dx - 1, dy - 1, WHITE, 1);
          }
          rings.draw(p, C, 1); drops.draw(p, C, 'front'); ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 5. 跃迁（缩地成寸腾挪移形 · 空间菱形裂隙星门 + 多重像素人形幻影 + 折跃星线）
  // =========================================================================
  FX.register({
    id: 'ability.yueqian',
    category: 'spell',
    name: '跃迁',
    subtitle: '虚空二阶 · 空间裂隙星门全队移形',
    element: 'none',
    elementLabel: '虚空移形',
    targetMode: 'allAllies',
    glyph: '跃',
    accent: '#a855f7',
    tags: ['菱形空间裂隙门', '点阵幻身残影', '全队折跃星链'],
    desc: '缩地成寸腾挪移形：每位友军身周撕开深靛星云空间裂隙星门，左右闪现多层点阵化幻身残影，并以青紫折跃弧线连成空间星阵！',
    duration: 0.56,
    create: function (env) {
      var V = fit(['#170936', '#5b21b6', '#a855f7', '#38bdf8', '#67e8f9', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, allT = env.targets.length ? env.targets : [o], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, V[4], V[3], V[2]] });
      var t = 0, sent = false;
      function drawGhostSilhouette(p, gx, gy, h, col, a) {
        if (a <= 0.03) return;
        // 像素风修仙者点阵化剪影（头冠 + 宽袍大袖 + 流光横扫纹）
        p.disc(gx, gy - h * 0.34, 4.2 * sK, col, a);
        p.poly([
          [gx - 7 * sK, gy - h * 0.16],
          [gx + 7 * sK, gy - h * 0.16],
          [gx + 10 * sK, gy + h * 0.36],
          [gx - 10 * sK, gy + h * 0.36],
        ], col, a * 0.72);
        // 横向空间扫描线感
        for (var sy = -h * 0.3; sy <= h * 0.3; sy += 4) {
          p.line(gx - 8 * sK, gy + sy, gx + 8 * sK, gy + sy, WHITE, a * 0.45);
        }
      }
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: allT.map(function (u) { return u.id; }), skin: 'void', badge: '跃迁 · 移形' });
            for (var i = 0; i < 76; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(70, 240) * sK;
              ps.spawn(i % 2 ? P.STREAK : P.STAR, h.x + R.range(-12, 12), h.y + R.range(-16, 16), Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.14, 0.34), R.pick([WHITE, V[4], V[2]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var u = clamp(t / 0.5), fk = 1 - smooth(0.32, 0.56, t);
          // 友军间弯曲空间折跃星链
          for (var i = 0; i < allT.length - 1; i++) {
            var a = allT[i], b = allT[i + 1];
            var mx = (a.x + b.x) * 0.5 + 14 * sK * Math.sin(t * 16 + i), my = (a.y + b.y) * 0.5;
            p.beam(a.x, a.y, mx, my, 2.2 * fk * sK, V[4], fk * 0.8);
            p.beam(mx, my, b.x, b.y, 2.2 * fk * sK, V[2], fk * 0.8);
          }
          // 每位友军背后的立体菱形空间裂隙星门
          for (var j = 0; j < allT.length; j++) {
            var h = allT[j];
            var open = ease.outBack(clamp(t / 0.14));
            var rx = 16 * sK * open, ry = 28 * sK * open;
            p.poly([[h.x, h.y - ry], [h.x + rx, h.y], [h.x, h.y + ry], [h.x - rx, h.y]], V[0], fk * 0.85);
            p.poly([[h.x, h.y - ry * 0.72], [h.x + rx * 0.72, h.y], [h.x, h.y + ry * 0.72], [h.x - rx * 0.72, h.y]], V[1], fk * 0.75);
            p.line(h.x, h.y - ry, h.x + rx, h.y, V[4], fk);
            p.line(h.x + rx, h.y, h.x, h.y + ry, V[2], fk);
            p.line(h.x, h.y + ry, h.x - rx, h.y, V[4], fk);
            p.line(h.x - rx, h.y, h.x, h.y - ry, V[2], fk);
            band(p, h.x, h.footY, (8 + 24 * ease.outCubic(u)) * sK, 0.24, 3.6 * fk, fk, V, function (g) { return Math.sin(g) < 0; }, u < 0.25);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var u = clamp(t / 0.48), fk = 1 - smooth(0.28, 0.54, t);
          for (var i = 0; i < allT.length; i++) {
            var h = allT[i];
            var shift = 22 * sK * Math.sin(u * Math.PI);
            // 左右飞出缩地成寸像素幻身残影
            drawGhostSilhouette(p, h.x - shift, h.y, 34 * sK, V[2], fk * 0.78);
            drawGhostSilhouette(p, h.x + shift, h.y, 34 * sK, V[4], fk * 0.78);
            if (u < 0.32) flare(p, h.x, h.y, 24 * sK * (1 - u / 0.32), 1 - u / 0.32, V);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 6. 灼心（隔空种毒炎余烬灼心腑 · 双股蠕动毒炎蛇 + 心口 8 瓣黑红噬心妖莲 + 窜动心火舌）
  // =========================================================================
  FX.register({
    id: 'ability.zhuoxin',
    category: 'spell',
    name: '灼心',
    subtitle: '烈火二阶 · 毒炎触蛇心口妖莲',
    element: 'fire',
    elementLabel: '毒炎灼心',
    targetMode: 'single',
    glyph: '灼',
    accent: '#fb7185',
    tags: ['双股蠕动毒炎蛇', '八瓣噬心黑红妖莲', '心口真火舌舔舐'],
    desc: '隔空种毒炎余烬灼心腑：两股如活蛇般蜿蜒扭动的毒炎丝钻入主目标胸口，轰然盛开八瓣黑红噬心妖莲并窜出连绵心火！',
    duration: 0.58,
    create: function (env) {
      var F = fit(['#23030d', '#881337', '#e11d48', '#f97316', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, F[4], F[3], F[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.13) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.03, shake: 0.18, amp: 4.4, targetIds: [u.id], skin: 'burn', badge: '灼心 · 毒炎种腑' });
            lights.add(u.x, u.y, 74 * sK, F[2], 0.98, 0.32);
            for (var i = 0; i < 72; i++) {
              var a = R.range(0, TAU), sp = R.range(75, 280) * sK;
              ps.spawn(i % 3 === 0 ? P.FIRE : (i % 2 ? P.EMBER : P.SPARK), u.x + R.range(-6, 6), u.y + R.range(-6, 6), Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.18, 0.4), F[2], R.range(2.2, 4.2) * sK, 0, PF.SMOKES);
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.13) {
            var age = t - 0.13, fk = 1 - smooth(0.24, 0.45, age);
            p.disc(u.x, u.y, 18 * sK * ease.outBack(clamp(age / 0.12)), F[0], fk * 0.72);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 双股扭动毒炎活蛇钻向心口
          if (t < 0.28) {
            var pr = ease.outQuad(clamp(t / 0.14)), fk = 1 - smooth(0.16, 0.28, t);
            var dx = u.x - o.frontX, dy = u.y - o.y, len = Math.max(1, Math.hypot(dx, dy));
            var nx = -dy / len, ny = dx / len;
            for (var s = 0; s < 2; s++) {
              var prev = null, dir = s === 0 ? 1 : -1;
              for (var k = 0; k <= 12; k++) {
                var q = (k / 12) * pr;
                var wv = Math.sin(q * Math.PI * 3.5 - t * 22 + s * Math.PI) * (11 * sK) * Math.sin(q * Math.PI) * dir;
                var px = o.frontX + dx * q + nx * wv, py = o.y + dy * q + ny * wv;
                if (prev) p.beam(prev[0], prev[1], px, py, (2.2 + 2.6 * (k / 12)) * fk * sK, function (uu, vv) { return vv < 0.4 ? F[4] : F[2]; }, fk);
                prev = [px, py];
              }
            }
          }
          // 主目标心口爆开八瓣黑红噬心妖莲 + 窜动真火舌
          if (t >= 0.12) {
            var age2 = t - 0.12, fk2 = 1 - smooth(0.24, 0.46, age2);
            var openK = ease.outBack(clamp(age2 / 0.14));
            drawPixelLotus(p, u.x, u.y, 24 * sK, 22 * sK, 8, age2 * 3.2, F, fk2, openK);
            // 莲心窜出 3 簇摇曳噬心真火舌
            drawFlame(p, u.x, u.y + 2, 7.5 * sK, 24 * sK * openK, F, t * 18, fk2, 1);
            drawFlame(p, u.x - 8 * sK, u.y + 4, 4.5 * sK, 15 * sK * openK, F, t * 20 + 2, fk2 * 0.88, 2);
            drawFlame(p, u.x + 8 * sK, u.y + 4, 4.5 * sK, 15 * sK * openK, F, t * 19 + 4, fk2 * 0.88, 3);
            if (age2 < 0.14) flare(p, u.x, u.y, 30 * sK * (1 - age2 / 0.14), 1 - age2 / 0.14, F);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 7. 山鬼谣（轻吟山鬼祝碧露润群生 · 双青鸾灵鸟掠阵 + 幽碧林雾 + 萤火碧露雨）
  // =========================================================================
  FX.register({
    id: 'ability.shangui-yao',
    category: 'spell',
    name: '山鬼谣',
    subtitle: '玄水二阶 · 青鸾衔露萤火满林',
    element: 'water',
    elementLabel: '山灵碧露',
    targetMode: 'allAllies',
    glyph: '谣',
    accent: '#2dd4bf',
    tags: ['双青鸾灵鸟掠阵', '山林幽碧灵雾', '萤火莲雨润群生'],
    desc: '轻吟山鬼祝，碧露润群生：两只青碧灵鸟翩然振翅掠过我方全阵，撒下漫天萤火碧露与幽碧月泉涟漪！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#042f2e', '#0f766e', '#14b8a6', '#5eead4', '#ccfbf1', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, allT = env.targets.length ? env.targets : [o], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: allT.map(function (u) { return u.id; }), skin: 'heal', heal: Math.round(235 + R.range(-15, 25)), badge: '山鬼碧露' });
            for (var i = 0; i < 84; i++) {
              var h = allT[i % allT.length];
              ps.spawn(i % 3 === 0 ? P.FLAKE : (i % 2 ? P.STAR : P.MOTE), h.x + R.range(-24, 24) * sK, h.footY - R.range(2, 34), R.range(-30, 30), -R.range(45, 135) * sK, R.range(0.22, 0.44), R.pick([WHITE, C[4], C[3], C[2]]), R.range(0.9, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var u = clamp(t / 0.52), fk = 1 - smooth(0.36, 0.58, t);
          // 山林幽碧月泉地面莲纹与雾霭
          for (var i = 0; i < allT.length; i++) {
            var h = allT[i];
            band(p, h.x, h.footY, (8 + 26 * ease.outCubic(u)) * sK, 0.24, 3.6 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
            drawPixelLotus(p, h.x, h.footY - 2, 18 * sK, 6.5 * sK, 6, t * 2 + i, C, fk * 0.82, ease.outBack(clamp(t / 0.18)));
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var u = clamp(t / 0.54), fk = 1 - smooth(0.4, 0.58, t);
          // 两只翩然掠过全阵的发光青鸾灵鸟（沿 S 形曲线上下穿梭并带星光尾迹）
          for (var b = 0; b < 2; b++) {
            var prog = clamp((t - b * 0.06) / 0.46);
            if (prog <= 0 || prog >= 1) continue;
            var dir = b === 0 ? 1 : -1;
            var sx = dir > 0 ? tb.minX - 20 : tb.maxX + 20;
            var ex = dir > 0 ? tb.maxX + 20 : tb.minX - 20;
            var bx = sx + (ex - sx) * prog;
            var by = tb.cy + (b === 0 ? -1 : 1) * Math.min(26, tb.halfH * 0.58) * Math.cos(prog * Math.PI * 1.5);
            // 尾迹丝带
            var prev = null;
            for (var k = 0; k < 6; k++) {
              var q = clamp(prog - k * 0.045);
              var tx = sx + (ex - sx) * q;
              var ty = tb.cy + (b === 0 ? -1 : 1) * Math.min(26, tb.halfH * 0.58) * Math.cos(q * Math.PI * 1.5);
              if (prev) p.beam(prev[0], prev[1], tx, ty, (2.6 - k * 0.35) * sK, C[3], fk * (1 - k * 0.16));
              prev = [tx, ty];
            }
            drawSpiritBird(p, bx, by, dir, t * 34 + b * 2, C, fk, sK);
            p.glow(bx, by, 22 * sK, C[3], 0.4 * fk);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 8. 浣溪沙（浣溪一曲净尘埃 · 宽阔像素体渲染天河清溪 + 浪花飞沫 + 物理水花玉莲）
  // =========================================================================
  FX.register({
    id: 'ability.huanxisha',
    category: 'spell',
    name: '浣溪沙',
    subtitle: '玄水三阶 · 天河清溪玉莲群疗',
    element: 'water',
    elementLabel: '净水回春',
    targetMode: 'allAllies',
    glyph: '浣',
    accent: '#67e8f9',
    tags: ['宽阔体渲染天河溪', '雪白浪花水珠', '全队净水玉莲台'],
    desc: '浣溪一曲净尘埃，碧水回春润枯骸：一条波光粼粼、翻卷雪白浪花的宽阔天河清溪横贯我方全阵，洗尽尘埃并托起净水玉莲！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#083344', '#0284c7', '#06b6d4', '#67e8f9', '#cffafe', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, allT = env.targets.length ? env.targets : [o], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var drops = new WaterDrops({ sy: 0.24, g: 480, onLand: function (d) { rings.add(d.x, d.z, 1, 10 * sK, 0.22, { n: 1, k: 0.85, hot: 0.04 }); } });
      var rings = new WaterRipples({ sy: 0.24 });
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + drops.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.09) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: allT.map(function (u) { return u.id; }), skin: 'heal', heal: Math.round(410 + R.range(-20, 35)), badge: '浣溪净尘' });
            for (var i = 0; i < 84; i++) {
              var h = allT[i % allT.length];
              ps.spawn(i % 2 ? P.STAR : P.FLAKE, h.x + R.range(-22, 22) * sK, h.footY - R.range(2, 28), R.range(-35, 35), -R.range(60, 175) * sK, R.range(0.2, 0.4), R.pick([WHITE, C[4], C[3]]), R.range(0.9, 2.2));
              if (i < 24) {
                drops.add({ x: h.x + R.range(-18, 18) * sK, z: h.footY / 0.24, h: R.range(6, 20), vx: R.range(-48, 48), vz: R.range(-18, 18), vh: R.range(80, 160), s: R.chance(0.4) ? 2 : 1, life: 0.34 });
              }
            }
          }
          drops.update(dt); rings.update(dt); ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          for (var i = 0; i < allT.length; i++) {
            drawPixelLotus(p, allT[i].x, allT[i].footY - 2, 23 * sK, 8.5 * sK, 8, -t * 1.8 + i, C, fk * 0.92, ease.outBack(clamp(t / 0.16)));
          }
          rings.draw(p, C, -1); drops.draw(p, C, 'back'); ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          var flow = clamp(t / 0.18);
          // 宽阔像素体渲染「天河清溪」：逐段绘制带深水底、碧水腰与雪白飞沫边的流光宽溪
          var isVert = tb.spanH > tb.spanW * 1.25;
          var steps = 22;
          var prev = null;
          for (var s = 0; s <= steps; s++) {
            var q = (s / steps) * flow;
            var x, y;
            if (isVert) {
              y = tb.headY - 8 + (tb.spanH + 16) * q;
              x = tb.cx + Math.sin(q * Math.PI * 3.2 - t * 18) * Math.min(26, tb.halfW * 0.8 + 14);
            } else {
              x = tb.minX - 14 + (tb.spanW + 28) * q;
              y = tb.cy + Math.sin(q * Math.PI * 3.2 - t * 18) * Math.min(24, tb.halfH * 0.65 + 10);
            }
            if (prev) {
              var envW = Math.sin((s / steps) * Math.PI);
              var w = (5 + 8.5 * envW) * fk * sK;
              // 深蓝河体 + 碧青波纹 + 雪白浪沫边缘
              p.beam(prev[0], prev[1], x, y, w, function (uu, vv) {
                if (vv > 0.78) return WHITE;
                if (vv < 0.35) return C[4];
                return ((Math.floor((uu * 14 - t * 24)) & 1) === 0) ? C[2] : C[1];
              }, fk * 0.92);
              if (s % 3 === 0) sparkle(p, x, y, 4.5 * sK * fk, WHITE, C[3], fk);
            }
            prev = [x, y];
          }
          rings.draw(p, C, 1); drops.draw(p, C, 'front'); ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 9. 惊蛰（春雷初动惊蛰起，三道紫电落苍冥 · 三条带角电龙连俯冲 + 紫青电笼）
  // =========================================================================
  FX.register({
    id: 'ability.jingzhe',
    category: 'spell',
    name: '惊蛰',
    subtitle: '木雷三阶 · 三条苍冥电龙连俯冲',
    element: 'wood',
    elementLabel: '紫电惊蛰',
    targetMode: 'single',
    glyph: '蛰',
    accent: '#a78bfa',
    tags: ['天穹苍冥雷裂', '三条紫青电龙俯冲', '三段高爆麻痹'],
    desc: '春雷初动惊蛰起，三道紫电落苍冥：苍穹裂开紫青天隙，三条带角含须的苍冥紫青电龙连续三拍俯冲噬爆主目标！',
    duration: 0.58,
    create: function (env) {
      var V = fit(['#170838', '#5b21b6', '#8b5cf6', '#c4b5fd', '#5eead4', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var topY = Math.max(6, u.headY - 76 * sK);
      var dragons = [
        { t0: 0.04, sx: u.x - 32 * sK, sy: topY + 6, bolt: zigzag(R, u.x - 28 * sK, topY + 6, u.x, u.y, 0.24, 0.38), hit: false, s: 0.9 },
        { t0: 0.16, sx: u.x + 32 * sK, sy: topY + 6, bolt: zigzag(R, u.x + 28 * sK, topY + 6, u.x, u.y, 0.24, 0.38), hit: false, s: 0.95 },
        { t0: 0.28, sx: u.x, sy: topY - 2, bolt: zigzag(R, u.x, topY, u.x, u.footY, 0.18, 0.34), hit: false, heavy: true, s: 1.22 },
      ];
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, V[4], V[3], V[2]] });
      var lights = new Lights(), t = 0;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          for (var i = 0; i < dragons.length; i++) {
            var d = dragons[i];
            if (!d.hit && t >= d.t0 + 0.06) {
              d.hit = true;
              env.hit({ casterAction: i === 0 ? 'cast' : null, casterId: o.id, stop: d.heavy ? 0.036 : 0.02, shake: d.heavy ? 0.22 : 0.12, amp: d.heavy ? 5.8 : 3.6, targetIds: [u.id], skin: 'void', damage: Math.round(255 + i * 55 + R.range(-15, 25)), crit: !!d.heavy, badge: '惊蛰×' + (i + 1) });
              lights.add(u.x, u.y, (d.heavy ? 80 : 54) * sK, i === 2 ? V[4] : V[2], 0.95, 0.22);
              for (var k = 0; k < (d.heavy ? 42 : 24); k++) {
                var a = R.range(0, TAU), sp = R.range(100, 350) * sK;
                ps.spawn(P.SPARK, u.x + R.range(-5, 5), u.y + R.range(-5, 5), Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.14, 0.32));
              }
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 穹顶苍冥紫青雷隙
          var rk = smooth(0, 0.06, t) * (1 - smooth(0.42, 0.57, t));
          if (rk > 0.02) {
            p.poly([
              [u.x - 38 * sK, topY + 6],
              [u.x, topY - 4],
              [u.x + 38 * sK, topY + 6],
              [u.x, topY + 13],
            ], V[0], rk * 0.9);
            p.line(u.x - 36 * sK, topY + 6, u.x, topY - 3, V[4], rk);
            p.line(u.x, topY - 3, u.x + 36 * sK, topY + 6, V[3], rk);
          }
          if (t >= 0.34) {
            var age = t - 0.34, fk = 1 - clamp(age / 0.24);
            scorchFloor(p, u.x, u.footY, 34 * sK, fk, fk, 5);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          for (var i = 0; i < dragons.length; i++) {
            var d = dragons[i], age = t - d.t0;
            if (age < 0 || age > 0.25) continue;
            var fk = 1 - smooth(0.11, 0.25, age);
            var prog = clamp(age / 0.08);
            drawLightningDragon(p, d.sx, d.sy, u.x, d.heavy ? u.footY - 4 : u.y, prog, t * 24 + i * 2, V, fk, sK * d.s);
            if (age >= 0.05) {
              crackleBolt(p, d.bolt, fk * 0.85, V, 0.38);
              if (age < 0.16) flare(p, u.x, u.y, (d.heavy ? 36 : 24) * sK * (1 - (age - 0.05) / 0.11), 1 - (age - 0.05) / 0.11, V);
              if (d.heavy) band(p, u.x, u.footY, (10 + 36 * ease.outCubic((age - 0.05) / 0.2)) * sK, 0.22, 4.4 * fk, fk, V, null, age < 0.1);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 10. 雷劫（T5 天品神通 · 敌我无亲疏全战场墨紫雷云海 + 7 道分叉灭世劫雷狂劈）
  // =========================================================================
  FX.register({
    id: 'ability.leijie',
    category: 'spell',
    name: '雷劫(天品)',
    subtitle: 'T5 天品 · 九天劫云无差别狂雷',
    element: 'wood',
    elementLabel: '天品雷劫',
    targetMode: 'randomAll',
    glyph: '劫',
    accent: '#e879f9',
    tags: ['全屏翻滚天劫雷海', '敌我7道分叉巨雷', '灭世紫金焦土'],
    desc: '九天劫雷无亲疏，一念引落万物焚：全战场天穹被墨紫劫云雷海彻底笼罩，七道粗大紫金分叉劫雷无差别轰劈敌我全场！',
    duration: 0.6,
    create: function (env) {
      var V = fit(['#120324', '#4c1d95', '#a855f7', '#e879f9', '#fef08a', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget;
      var allT = env.targets.length ? env.targets : [primary], sK = env.isPortrait ? 0.86 : 1.08;
      // 保证至多 7 道错峰劫雷，主目标首劈且最粗
      var strikes = [];
      for (var i = 0; i < Math.min(7, Math.max(allT.length, 4)); i++) {
        var tu = allT[i % allT.length];
        var sx = clamp(tu.x + R.range(-18, 18), 8, env.w - 8);
        strikes.push({
          u: tu,
          t0: i === 0 ? 0.07 : 0.09 + (i - 1) * 0.045,
          bolt: zigzag(R, sx, 8, tu.x, tu.footY, 0.2, 0.36),
          branch: zigzag(R, (sx + tu.x) * 0.5, tu.footY * 0.42, tu.x + R.range(-26, 26) * sK, tu.footY - 4, 0.32, 0.44),
          hit: false,
          isMain: i === 0,
        });
      }
      var ps = new Particles({ rng: R, ground: function () { return env.h * 0.82; }, sparks: [WHITE, V[4], V[3], V[2]] });
      var lights = new Lights(), t = 0;
      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          for (var i = 0; i < strikes.length; i++) {
            var b = strikes[i];
            if (!b.hit && t >= b.t0) {
              b.hit = true;
              env.hit({ casterAction: i === 0 ? 'cast' : null, casterId: o.id, stop: b.isMain ? 0.038 : 0, shake: b.isMain ? 0.26 : 0.1, amp: b.isMain ? 6.6 : 3.4, targetIds: [b.u.id], skin: 'void', damage: Math.round(b.isMain ? 720 : 410), crit: b.isMain, badge: b.isMain ? '天品雷劫' : '劫雷无亲疏' });
              lights.add(b.u.x, b.u.y, (b.isMain ? 86 : 52) * sK, b.isMain ? V[4] : V[2], 0.9, 0.22);
              for (var k = 0; k < (b.isMain ? 48 : 16); k++) {
                var a = R.range(0, TAU), sp = R.range(100, 380) * sK;
                ps.spawn(P.SPARK, b.u.x + R.range(-6, 6), b.u.y + R.range(-6, 6), Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.14, 0.34));
              }
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 压暗全屏天幕 + 翻滚墨紫天劫雷云海
          var ck = smooth(0, 0.07, t) * (1 - smooth(0.42, 0.59, t));
          if (ck > 0.02) {
            unlight(p, env.w * 0.5, env.h * 0.45, Math.max(env.w, env.h) * 0.72, 0.36 * ck);
            // 有机错落翻滚的厚重墨紫劫云海（非等距圆盘）
            var cloudPts = [0.06, 0.17, 0.29, 0.42, 0.55, 0.69, 0.82, 0.94];
            for (var ci = 0; ci < cloudPts.length; ci++) {
              var cx = env.w * cloudPts[ci] + Math.sin(t * 5 + ci * 2.1) * 5;
              var cy = 6 + ((ci * 7) % 9) + Math.cos(t * 7 + ci * 1.7) * 2.2;
              var cr = (17 + ((ci * 11) % 10)) * sK;
              p.disc(cx, cy, cr, V[0], 0.92 * ck);
              p.disc(cx - cr * 0.35, cy + 4, cr * 0.68, V[1], 0.66 * ck);
              if (ci % 2 === 0) p.glow(cx, cy + 5, cr * 1.15, V[2], 0.26 * ck);
            }
            // 云层内部游走折线雷脉
            for (var ri = 0; ri < 3; ri++) {
              var rx0 = env.w * (0.12 + ri * 0.28), rx1 = rx0 + env.w * 0.26;
              var ry0 = 10 + Math.sin(t * 28 + ri * 3) * 4, ry1 = 12 + Math.cos(t * 24 + ri * 2) * 4;
              p.line(rx0, ry0, (rx0 + rx1) * 0.5, (ry0 + ry1) * 0.5 + 3, V[3], 0.55 * ck);
              p.line((rx0 + rx1) * 0.5, (ry0 + ry1) * 0.5 + 3, rx1, ry1, WHITE, 0.42 * ck);
            }
          }
          for (var i = 0; i < strikes.length; i++) {
            var b = strikes[i], age = t - b.t0;
            if (age < 0 || age > 0.32) continue;
            scorchFloor(p, b.u.x, b.u.footY, (b.isMain ? 38 : 22) * sK, 1 - age / 0.32, 1 - age / 0.32, b.isMain ? 6 : 4);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          for (var i = 0; i < strikes.length; i++) {
            var b = strikes[i], age = t - b.t0;
            if (age < 0 || age > 0.28) continue;
            var fk = 1 - age / 0.28;
            if (age < 0.11) {
              var bk = 1 - age / 0.11;
              p.beam(b.u.x, 6, b.u.x, b.u.footY, (b.isMain ? 15 : 7.5) * bk * sK, function (uu, vv) { return vv < 0.46 ? WHITE : (vv < 0.76 ? V[4] : V[2]); }, bk);
            }
            strokeBolt(p, b.bolt, (b.isMain ? 4.4 : 2.8) * fk * sK, V, fk);
            crackleBolt(p, b.branch, fk * 0.8, V, 0.36);
            band(p, b.u.x, b.u.footY, (8 + (b.isMain ? 38 : 22) * ease.outCubic(age / 0.28)) * sK, 0.22, (b.isMain ? 4.8 : 3.0) * fk, fk, V, null, age < 0.06);
            if (age < 0.1) flare(p, b.u.x, b.u.y, (b.isMain ? 36 : 20) * sK * (1 - age / 0.1), 1 - age / 0.1, V);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 11. 狱火之王（T5 天品 · 吞尽敌方燃烧火流倒灌入体 → 实体羽片烈焰魔翼 + 三尖火冠 + 炼狱火海）
  // =========================================================================
  FX.register({
    id: 'ability.yuhuo-zhiwang',
    category: 'spell',
    buffLabel: '狱火君王',
    name: '狱火之王(天品)',
    subtitle: 'T5 天品 · 吞噬燃魂化身炼狱君王',
    element: 'fire',
    elementLabel: '炼狱君火',
    targetMode: 'self',
    glyph: '王',
    accent: '#ff4500',
    tags: ['敌阵燃魂倒灌吞噬', '实体锯齿熔岩魔翼', '火冠焦土双态常驻'],
    desc: '吞尽人间无名火，独坐炼狱称君王：从敌阵强行抽吸滚滚燃烧火龙倒灌入体，骤然展开遮天锯齿熔岩魔翼与三尖火冠，脚踏炼狱火海！',
    duration: 0.6,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      // 模拟从对阵敌方所在方向抽吸火流（真实机制：devourBuffId = buff.ranhun）
      var enemyX = o.x < env.w * 0.5 ? env.w * 0.78 : env.w * 0.22;
      var fireSources = [
        { x: enemyX, y: o.y - 34 * sK },
        { x: enemyX + (o.x < env.w * 0.5 ? 10 : -10), y: o.y },
        { x: enemyX, y: o.y + 34 * sK },
      ];
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          // 0 ~ 0.16s：八方与敌阵火流疯狂倒灌涌入自身
          if (t < 0.16) {
            for (var k = 0; k < 4; k++) {
              var src = fireSources[k % fireSources.length];
              var px = src.x + R.range(-14, 14), py = src.y + R.range(-12, 12);
              ps.spawn(P.FIRE, px, py, (o.x - px) * 7.5, (o.y - py) * 7.5, 0.15, 0, R.range(2.6, 4.4) * sK, 0, PF.SMOKES);
            }
          }
          if (!sent && t >= 0.16) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.036, shake: 0.26, amp: 5.8, targetIds: [o.id], skin: 'burn', badge: '狱火之王 · 吞炎称王' });
            lights.add(o.x, o.y, 92 * sK, F[3], 1.0, 0.34);
            for (var i = 0; i < 88; i++) {
              var aa = R.range(0, TAU), sp = R.range(100, 350) * sK;
              ps.spawn(i % 3 === 0 ? P.FIRE : P.SPARK, o.x + R.range(-12, 12), o.y + R.range(-12, 12), Math.cos(aa) * sp, Math.sin(aa) * sp - 75, R.range(0.18, 0.42), 0, R.range(2.8, 5.2) * sK, 0, PF.SMOKES);
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 阶段 1：敌阵燃魂火流弯曲倒灌
          if (t < 0.2) {
            var dk = 1 - smooth(0.13, 0.2, t), pr = clamp(t / 0.15);
            for (var i = 0; i < fireSources.length; i++) {
              var s = fireSources[i], prev = null;
              for (var j = 0; j <= 10; j++) {
                var q = (j / 10) * pr;
                var px = s.x + (o.x - s.x) * q;
                var py = s.y + (o.y - s.y) * q + Math.sin(q * Math.PI) * (i - 1) * 18 * sK;
                if (prev) p.beam(prev[0], prev[1], px, py, (2 + 4 * q) * dk * sK, function (uu, vv) { return vv < 0.4 ? F[6] : F[3]; }, dk);
                prev = [px, py];
              }
            }
          }
          // 阶段 2：炼狱焦土 + 实体羽片烈焰魔翼展开 + 脚底环绕真火舌
          if (t >= 0.15) {
            var age = t - 0.15, fk = 1 - smooth(0.28, 0.45, age), sp = ease.outBack(clamp(age / 0.13));
            scorchFloor(p, o.x, o.footY, 44 * sK, 1 - clamp(age / 0.44), fk, 6);
            drawInfernoWings(p, o.x, o.y, 50 * sK, sp, 1 + 0.08 * Math.sin(age * 24), F, fk);
            // 脚下炼狱火环真火舌
            for (var f = -2; f <= 2; f++) {
              drawFlame(p, o.x + f * 11 * sK, o.footY + 2, 5.5 * sK, (14 + (2 - Math.abs(f)) * 5) * sK * sp, F, t * 18 + f * 1.7, fk * 0.9, f + 3);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.15) {
            var age = t - 0.15, fk = 1 - smooth(0.28, 0.45, age), sp = ease.outBack(clamp(age / 0.12));
            drawInfernoCrown(p, o.x, o.headY - 8 * sK, sK * sp, F, fk, t);
            if (age < 0.16) flare(p, o.x, o.y, 40 * sK * (1 - age / 0.16), 1 - age / 0.16, F);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
    createPersistent: function (env) {
      var F = fit(FX.PAL.explosion, 8);
      return {
        countParticles: function () { return 10; },
        drawBack: function (p, t, anc) {
          var flap = 0.92 + 0.1 * Math.sin(t * 5.2);
          drawInfernoWings(p, anc.x, anc.y, Math.max(32, anc.w * 0.85), 1, flap, F, 0.76);
          drawFlame(p, anc.x - anc.w * 0.36, anc.footY + 1, 4.5, 13, F, t * 12, 0.72, 1);
          drawFlame(p, anc.x + anc.w * 0.36, anc.footY + 1, 4.5, 13, F, t * 12 + 2.4, 0.72, 2);
        },
        draw: function (p, t, anc) {
          drawInfernoCrown(p, anc.x, anc.headY - 6, 0.78, F, 0.92, t);
        },
      };
    },
  });

  // =========================================================================
  // 12 & 13. 双极转换·阴 / 阳（T5 天品 · 实心着色器旋转太极双鱼大盘 + 剑法互转爆发）
  // =========================================================================
  function registerShuangji(isYang) {
    var id = isYang ? 'ability.shuangji-yang' : 'ability.shuangji-yin';
    var name = isYang ? '双极转换·阳(天品)' : '双极转换·阴(天品)';
    var accent = isYang ? '#f59e0b' : '#38bdf8';
    FX.register({
      id: id,
      category: 'spell',
      buffLabel: isYang ? '双极·阳' : '双极·阴',
      name: name,
      subtitle: isYang ? 'T5 天品 · 化法作力实心太极阳盘' : 'T5 天品 · 转力为法实心太极阴盘',
      element: 'none',
      elementLabel: isYang ? '太极阳极' : '太极阴极',
      targetMode: 'self',
      glyph: isYang ? '阳' : '阴',
      accent: accent,
      tags: ['实心旋转太极双鱼', isYang ? '星法坍缩化金锋' : '金锋入玄化月华', '太极双态常驻'],
      desc: isYang
        ? '凝神为锋，化法作力：巨大实心太极双鱼大盘于身周疾旋，将幽蓝法力尽数吞入阳鱼，轰然炸裂为炽金白热交叉武锋！'
        : '敛锋入玄，转力为法：巨大实心太极双鱼大盘于身周逆旋，将炽金锋芒尽数沉入阴鱼，绽放出深邃月华星蓝法环！',
      duration: 0.58,
      create: function (env) {
        var GOLD = fit(['#3b1504', '#b45309', '#f59e0b', '#fde047', '#fef9c3', '#ffffff'], 6);
        var BLUE = fit(['#081b38', '#1d4ed8', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'], 6);
        var MAIN = isYang ? GOLD : BLUE, SUB = isYang ? BLUE : GOLD;
        var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.1;
        var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, MAIN[4], MAIN[3], SUB[3]] });
        var lights = new Lights(), t = 0, sent = false;
        return {
          duration: 0.58,
          countParticles: function () { return ps.list.length; },
          update: function (dt) {
            t += dt;
            if (t < 0.14) {
              for (var k = 0; k < 3; k++) {
                var a = R.range(0, TAU), d = R.range(24, 46) * sK;
                var px = o.x + Math.cos(a) * d, py = o.y + Math.sin(a) * d;
                ps.spawn(P.STREAK, px, py, (o.x - px) * 8, (o.y - py) * 8, 0.12, SUB[3]);
              }
            }
            if (!sent && t >= 0.14) {
              sent = true;
              env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.028, shake: 0.18, amp: 4.2, targetIds: [o.id], skin: isYang ? 'gold' : 'ice', badge: isYang ? '双极·阳(化法作力)' : '双极·阴(转力为法)' });
              lights.add(o.x, o.y, 78 * sK, MAIN[3], 0.95, 0.3);
              for (var i = 0; i < 72; i++) {
                var aa = R.range(0, TAU), sp = R.range(85, 290) * sK;
                ps.spawn(i % 2 ? P.STAR : P.STREAK, o.x, o.y, Math.cos(aa) * sp, Math.sin(aa) * sp, R.range(0.18, 0.38), R.pick([WHITE, MAIN[4], MAIN[3]]), R.range(1.0, 2.2));
              }
            }
            ps.update(dt); lights.update(dt);
          },
          drawBack: function (p) {
            var fk = 1 - smooth(0.36, 0.58, t);
            var open = ease.outBack(clamp(t / 0.15));
            // 脚下旋转八卦阵盘
            drawBaguaArray(p, o.x, o.footY, 30 * sK * open, 8 * sK, t * (isYang ? 6.5 : -6.5), MAIN[2], WHITE, fk * 0.9, 8);
            // 身后巨大实心太极双鱼大圆盘！
            drawTaijiDisc(p, o.x, o.y, 24 * sK * open, t * (isYang ? 11 : -11),
              isYang ? GOLD[4] : BLUE[4],
              isYang ? BLUE[0] : GOLD[0],
              MAIN[3], fk * 0.92);
            ps.draw(p, 'back');
          },
          draw: function (p) {
            var fk = 1 - smooth(0.34, 0.58, t);
            if (t >= 0.14) {
              var age = t - 0.14, k = clamp(age / 0.4), ek = 1 - k;
              if (isYang) {
                // 阳极（化法作力）：四方迸出炽金交叉霸道剑锋光刃
                for (var b = 0; b < 4; b++) {
                  var ang = (b * Math.PI) / 2 + 0.78 + age * 2.2;
                  var r0 = 8 * sK, r1 = (14 + 34 * ease.outCubic(k)) * sK;
                  p.beam(o.x + Math.cos(ang) * r0, o.y + Math.sin(ang) * r0, o.x + Math.cos(ang) * r1, o.y + Math.sin(ang) * r1, 3.6 * ek * sK, function (uu, vv) { return vv < 0.45 ? WHITE : GOLD[3]; }, ek);
                }
              } else {
                // 阴极（转力为法）：绽放星月双法环与八方星辰符印
                p.ring(o.x, o.y, (12 + 30 * ease.outCubic(k)) * sK, 3.2 * ek, BLUE[4], ek);
                for (var s = 0; s < 6; s++) {
                  var sa = (s / 6) * TAU - age * 5;
                  var sx = o.x + Math.cos(sa) * (26 * sK * ease.outCubic(Math.min(1, k * 2)));
                  var sy = o.y + Math.sin(sa) * (26 * sK * ease.outCubic(Math.min(1, k * 2)));
                  sparkle(p, sx, sy, 6 * sK * ek, WHITE, BLUE[3], ek);
                }
              }
              if (age < 0.18) flare(p, o.x, o.y, 34 * sK * (1 - age / 0.18), 1 - age / 0.18, MAIN);
            }
            ps.draw(p, 'front'); lights.draw(p);
          },
        };
      },
      createPersistent: function (env) {
        var GOLD = fit(FX.PAL.gold, 6), BLUE = fit(FX.PAL.water, 6);
        var MAIN = isYang ? GOLD : BLUE, SUB = isYang ? BLUE : GOLD;
        return {
          countParticles: function () { return 4; },
          drawBack: function (p, t, anc) {
            drawTaijiDisc(p, anc.x, anc.y, Math.min(20, anc.w * 0.56), t * (isYang ? 2.4 : -2.4),
              isYang ? GOLD[4] : BLUE[4],
              isYang ? BLUE[0] : GOLD[0],
              MAIN[3], 0.52);
            drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.68, 5.5, t * (isYang ? 1.8 : -1.8), MAIN[3], WHITE, 0.72, 8);
          },
          draw: function (p, t, anc) {
            var a = t * (isYang ? 3.8 : -3.8);
            var rx = anc.w * 0.58, ry = 10;
            sparkle(p, anc.x + Math.cos(a) * rx, anc.y + Math.sin(a) * ry, 4.5, WHITE, MAIN[4], 0.9);
            sparkle(p, anc.x - Math.cos(a) * rx, anc.y - Math.sin(a) * ry, 3.8, SUB[4], SUB[3], 0.8);
          },
        };
      },
    });
  }
  registerShuangji(false);
  registerShuangji(true);
})(window);
