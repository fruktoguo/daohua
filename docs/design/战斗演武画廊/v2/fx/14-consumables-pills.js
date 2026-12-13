/**
 * 14 · 战斗丹药全集（S 级剂型分型重铸版 · 全部 12 味战斗可用丹药 · 全员 <= 0.58s）
 * 严格对照 config/game-data/items/pills.json 真实剂型与文案逐味定制：
 *   散剂系：止血散(朱翠叶旋) · 凝气散(风眼涡旋羽纹) · 回元散(赤翠急救十字爆)
 *   玉膏系：生肌膏(玉匣碧膏宽缎缠身) · 续脉膏(任督经脉六穴点亮贯顶)
 *   丹丸系：顺气丸(清凉高光灵丸风弧) · 黄芽丹(三株破土鎏金嫩芽) · 合气丹(六合光梭聚爆) · 玄元丹(玄武六角龟甲晶盾) · 培元丹(百川星海潮汐)
 *   圣药系：大还丹(丹火缠绕赤金巨丹+九瓣圣莲) · 九转还灵丹(九颗仙丹九宫旋合+华盖双莲)
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var drawBaguaArray = FX.drawBaguaArray, drawPixelLotus = FX.drawPixelLotus, drawFlame = FX.drawFlame;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  // =========================================================================
  // 丹药专属 S 级像素体渲染原语
  // =========================================================================

  /** 立体高光像素圆丹（带暗影球底、中调丹身、丹纹旋光与球面高光点） */
  function drawPixelPillOrb(p, cx, cy, r, pal, alpha, rot) {
    if (alpha <= 0.02 || r < 1.5) return;
    p.circle(cx, cy, r, pal[0], alpha * 0.95);
    p.circle(cx - r * 0.08, cy - r * 0.08, r * 0.85, pal[2], alpha);
    p.circle(cx - r * 0.22, cy - r * 0.24, r * 0.52, pal[3], alpha);
    // 球面旋转丹纹弧线
    if (r >= 4) {
      var a = rot || 0;
      p.line(cx + Math.cos(a) * r * 0.65, cy + Math.sin(a) * r * 0.35, cx - Math.cos(a) * r * 0.65, cy - Math.sin(a) * r * 0.35, pal[pal.length - 1], alpha * 0.65);
    }
    p.disc(cx - r * 0.32, cy - r * 0.34, Math.max(1, r * 0.24), WHITE, alpha);
  }

  /** 像素实体草木药叶（菱形弧叶 + 中脉） */
  function drawHerbLeaf(p, x, y, len, angle, pal, alpha) {
    if (alpha <= 0.02) return;
    var ca = Math.cos(angle), sa = Math.sin(angle), nx = -sa * len * 0.38, ny = ca * len * 0.38;
    p.poly([
      [x + ca * len * 0.65, y + sa * len * 0.65],
      [x + nx, y + ny],
      [x - ca * len * 0.55, y - sa * len * 0.55],
      [x - nx, y - ny],
    ], pal[2], alpha);
    p.line(x - ca * len * 0.45, y - sa * len * 0.45, x + ca * len * 0.55, y + sa * len * 0.55, WHITE, alpha * 0.72);
  }

  /** 像素实体「破土金芽幼苗」（用于黄芽丹） */
  function drawGoldenSprout(p, bx, footY, h, sway, pal, alpha) {
    if (alpha <= 0.02 || h < 4) return;
    var tx = bx + sway * 4, ty = footY - h;
    var mx = bx + sway * 1.6, my = footY - h * 0.55;
    p.beam(bx, footY, mx, my, 1.8, pal[2], alpha);
    p.beam(mx, my, tx, ty, 1.5, pal[3], alpha);
    // 左右两片舒展嫩芽金叶
    drawHerbLeaf(p, tx - 4, ty + 1, h * 0.38, -2.5 + sway * 0.2, pal, alpha);
    drawHerbLeaf(p, tx + 4, ty + 1, h * 0.38, -0.6 + sway * 0.2, pal, alpha);
    p.dot(tx, ty - 1, WHITE, alpha);
  }

  /** 像素实体「六角蜂巢玄武龟甲盾」（用于玄元丹） */
  function drawTurtleHexShield(p, cx, cy, r, pal, alpha) {
    if (alpha <= 0.02 || r < 4) return;
    var pts = [];
    for (var i = 0; i < 6; i++) {
      var a = (i * TAU) / 6 - Math.PI / 6;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    p.poly(pts, pal[0], alpha * 0.62);
    // 内六角龟甲纹 + 6 条甲片接缝
    for (var j = 0; j < 6; j++) {
      var p0 = pts[j], p1 = pts[(j + 1) % 6];
      p.line(p0[0], p0[1], p1[0], p1[1], pal[3], alpha);
      var ix = cx + (p0[0] - cx) * 0.52, iy = cy + (p0[1] - cy) * 0.52;
      var ix2 = cx + (p1[0] - cx) * 0.52, iy2 = cy + (p1[1] - cy) * 0.52;
      p.line(ix, iy, ix2, iy2, pal[2], alpha * 0.88);
      p.line(ix, iy, p0[0], p0[1], pal[2], alpha * 0.85);
    }
    p.disc(cx, cy, r * 0.22, WHITE, alpha * 0.85);
  }

  // =========================================================================
  // 1. 止血散（散剂 · 草木凝朱粉，敷之血自宁 · 朱翠双色粉旋 + 飞舞草木灵叶）
  // =========================================================================
  FX.register({
    id: 'item.zhixue-powder',
    category: 'pill',
    buffLabel: '止血散·回春',
    name: '止血散',
    subtitle: '疗伤散剂 · 朱翠草木药粉双旋',
    element: 'wood',
    elementLabel: '草木散剂',
    targetMode: 'self',
    glyph: '血',
    accent: '#4ade80',
    tags: ['朱砂翠木双粉旋', '飘舞草木药叶', '回春减伤常驻'],
    desc: '草木凝朱粉，敷之血自宁：朱砂止血粉与碧翠草木药华交织成双螺旋粉尘风旋敷裹周身，夹杂飞舞灵叶。',
    duration: 0.54,
    create: function (env) {
      var G = fit(['#052e16', '#15803d', '#4ade80', '#bbf7d0', '#ffffff'], 5);
      var RCOL = fit(['#450a0a', '#dc2626', '#fb7185', '#fecdd3', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[3], G[2], RCOL[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.06) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 120, badge: '止血散·回春' });
            for (var i = 0; i < 64; i++) {
              var a = R.range(0, TAU), rr = R.range(6, 26) * sK;
              ps.spawn(P.MOTE, o.x + Math.cos(a) * rr, o.footY - R.range(2, 24), -Math.sin(a) * 55, -R.range(50, 140) * sK, R.range(0.2, 0.42), i % 3 === 0 ? RCOL[2] : G[2], R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          band(p, o.x, o.footY, (10 + 22 * ease.outCubic(clamp(t / 0.42))) * sK, 0.24, 3.0 * fk, fk, G, function (g) { return Math.sin(g) < 0; });
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t), hMax = 44 * sK * ease.outCubic(clamp(t / 0.22));
          // 朱红 + 翠绿双股螺旋药粉飘带
          for (var s = 0; s < 2; s++) {
            var prev = null, pal = s === 0 ? G : RCOL;
            for (var k = 0; k <= 12; k++) {
              var q = k / 12, ang = t * 14 + s * Math.PI + q * TAU * 1.4;
              var rx = (18 * (1 - q * 0.45) + 4) * sK;
              var px = o.x + Math.cos(ang) * rx, py = o.footY - q * hMax;
              if (prev) p.beam(prev[0], prev[1], px, py, (2.6 - q * 1.0) * fk * sK, pal[2], fk * 0.9);
              prev = [px, py];
            }
          }
          // 6 片绕身飞舞的碧绿草木灵叶
          for (var l = 0; l < 6; l++) {
            var la = t * 7.5 + (l * TAU) / 6;
            var lx = o.x + Math.cos(la) * 20 * sK, ly = o.footY - 6 - ((t * 68 + l * 8) % 38) * sK;
            drawHerbLeaf(p, lx, ly, 7.5 * sK, la + 0.8, l % 3 === 0 ? RCOL : G, fk);
          }
          p.glow(o.x, o.y, 26 * sK, G[2], 0.3 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var G = fit(['#052e16', '#16a34a', '#4ade80', '#bbf7d0', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { band(p, anc.x, anc.footY, anc.w * 0.54, 0.22, 1.5, 0.55, G, function (g) { return Math.sin(g) < 0; }); },
        draw: function (p, t, anc) {
          for (var i = 0; i < 3; i++) {
            var a = t * 2.6 + (i * TAU) / 3;
            drawHerbLeaf(p, anc.x + Math.cos(a) * anc.w * 0.46, anc.y + Math.sin(a * 1.5) * 10, 5.5, a, G, 0.82);
          }
        },
      };
    },
  });

  // =========================================================================
  // 2. 顺气丸（丹丸 · 丸转清凉顺气脉 · 冰蓝立体旋转圆丸 + 清风提速双弧）
  // =========================================================================
  FX.register({
    id: 'item.shunqi-pill',
    category: 'pill',
    buffLabel: '顺气丸·凝神',
    name: '顺气丸',
    subtitle: '清凉丹丸 · 旋转冰丸清风提速',
    element: 'water',
    elementLabel: '清凉丹丸',
    targetMode: 'self',
    glyph: '气',
    accent: '#38bdf8',
    tags: ['立体高光冰蓝丹丸', '清凉顺气风弧', '回蓝提攻速常驻'],
    desc: '丸转清凉顺气脉：冰蓝高光清凉丹丸悬空急转炸开清冽灵雾与顺气双风弧，回复灵力并提高攻速。',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.1) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'ice', badge: '顺气丸·回蓝/攻速+5%' });
            for (var i = 0; i < 52; i++) {
              var a = R.range(0, TAU), sp = R.range(65, 220) * sK;
              ps.spawn(i % 2 ? P.STAR : P.STREAK, o.x, o.y - 6 * sK, Math.cos(a) * sp, Math.sin(a) * sp - 25, R.range(0.16, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          band(p, o.x, o.footY, (10 + 24 * ease.outCubic(clamp(t / 0.44))) * sK, 0.24, 3.0 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          // 0~0.14 立体旋转清凉圆丸凌空浮现并爆碎为风环
          if (t < 0.16) {
            var sc = ease.outBack(clamp(t / 0.08)) * (1 - smooth(0.11, 0.16, t));
            drawPixelPillOrb(p, o.x, o.y - 6 * sK, 8.5 * sK * sc, C, 1, t * 24);
          }
          if (t >= 0.09) {
            var age = t - 0.09, k = clamp(age / 0.4), ek = 1 - k;
            // 三层斜切清凉疾风弧（象征攻速+5%与清气顺脉）
            for (var w = 0; w < 3; w++) {
              var prev = null, yOff = (w - 1) * 11 * sK;
              var r = (14 + 16 * ease.outCubic(k)) * sK;
              for (var s = 0; s <= 10; s++) {
                var a = t * 14 + w * 2.1 + (s / 10) * 2.2;
                var px = o.x + Math.cos(a) * r, py = o.y + yOff + Math.sin(a) * r * 0.3;
                if (prev) p.beam(prev[0], prev[1], px, py, (2.4 - (s / 10) * 1.4) * ek * sK, s < 4 ? WHITE : C[2], ek * 0.92);
                prev = [px, py];
              }
            }
            if (age < 0.14) flare(p, o.x, o.y - 6 * sK, 24 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { band(p, anc.x, anc.footY, anc.w * 0.54, 0.22, 1.5, 0.55, C, function (g) { return Math.sin(g) < 0; }); },
        draw: function (p, t, anc) {
          var a = t * 5.2;
          drawPixelPillOrb(p, anc.x + Math.cos(a) * anc.w * 0.5, anc.y - 4 + Math.sin(a) * 6, 3.0, C, 0.9, t * 8);
        },
      };
    },
  });

  // =========================================================================
  // 3. 生肌膏（玉膏 · 金创生肌肉芽速生 · 玉匣倾膏 + 两条碧玉凝脂宽绸带裹身愈合）
  // =========================================================================
  FX.register({
    id: 'item.shengji-balm',
    category: 'pill',
    buffLabel: '生肌膏·复肌',
    name: '生肌膏',
    subtitle: '一阶玉膏 · 碧玉琼脂宽带覆肌',
    element: 'wood',
    elementLabel: '碧玉药膏',
    targetMode: 'self',
    glyph: '肌',
    accent: '#2dd4bf',
    tags: ['白玉药匣虚影', '双碧玉琼脂宽绸带', '复肌减伤护膜'],
    desc: '金创生肌，肉芽速生：白玉药匣悬顶倾下晶莹碧玉琼脂，化作两条温润宽绸光带贴身缠绕，铸就柔韧护肌光膜！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#042f2e', '#0d9488', '#2dd4bf', '#99f6e4', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 220, badge: '生肌膏·复肌减伤' });
            for (var i = 0; i < 48; i++) {
              ps.spawn(P.STAR, o.x + R.range(-20, 20) * sK, o.footY - R.range(4, 38) * sK, R.range(-22, 22), -R.range(30, 95) * sK, R.range(0.2, 0.4), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          // 温润碧玉护肌蚕茧光膜
          p.disc(o.x, o.y, 18 * sK * ease.outBack(clamp(t / 0.14)), C[1], fk * 0.42);
          p.ring(o.x, o.y, 20 * sK, 2.2 * fk, C[3], fk * 0.85);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          // 顶悬倾斜的白玉药匣（矩形玉罐 + 碧玉膏口）
          if (t < 0.26) {
            var jk = 1 - smooth(0.16, 0.26, t), jy = o.headY - 14 * sK;
            p.poly([[o.x - 7 * sK, jy - 4 * sK], [o.x + 7 * sK, jy - 4 * sK], [o.x + 6 * sK, jy + 5 * sK], [o.x - 6 * sK, jy + 5 * sK]], C[3], jk);
            p.beam(o.x - 5 * sK, jy - 4 * sK, o.x + 5 * sK, jy - 4 * sK, 2 * sK, WHITE, jk);
            p.beam(o.x, jy + 5 * sK, o.x, o.y, 3.2 * sK * jk, C[2], jk * 0.9);
          }
          // 两条宽幅柔滑的碧玉琼脂绸带缠绕躯体
          var wrap = clamp((t - 0.04) / 0.24);
          for (var b = 0; b < 2; b++) {
            var prev = null;
            for (var s = 0; s <= 14; s++) {
              var q = (s / 14) * wrap;
              var ang = q * TAU * 1.6 + b * Math.PI + t * 8;
              var px = o.x + Math.cos(ang) * 19 * sK;
              var py = o.headY + 4 + q * (o.footY - o.headY - 6);
              if (prev) p.beam(prev[0], prev[1], px, py, 3.8 * fk * sK, function (uu, vv) { return vv < 0.42 ? WHITE : C[2]; }, fk * 0.9);
              prev = [px, py];
            }
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#042f2e', '#0d9488', '#2dd4bf', '#99f6e4', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { p.ring(anc.x, anc.y, anc.w * 0.56, 1.5, C[2], 0.48 + 0.18 * Math.sin(t * 4)); },
        draw: function (p, t, anc) {
          var a = t * 3.0;
          p.disc(anc.x + Math.cos(a) * anc.w * 0.54, anc.y + Math.sin(a) * 10, 2.0, C[3], 0.85);
          p.disc(anc.x - Math.cos(a) * anc.w * 0.54, anc.y - Math.sin(a) * 10, 1.6, WHITE, 0.8);
        },
      };
    },
  });

  // =========================================================================
  // 4. 凝气散（散剂 · 调气顺脉吐纳归心 · 八方蓝尘聚心风眼涡旋 + 三青风羽）
  // =========================================================================
  FX.register({
    id: 'item.ningqi-powder',
    category: 'pill',
    buffLabel: '凝气散·凝神',
    name: '凝气散',
    subtitle: '一阶灵散 · 湛蓝气旋风羽归心',
    element: 'water',
    elementLabel: '聚气灵散',
    targetMode: 'self',
    glyph: '凝',
    accent: '#60a5fa',
    tags: ['八方灵粉聚心涡旋', '三枚疾速青蓝风羽', '回蓝提速+10%'],
    desc: '调气顺脉，吐纳归心：湛蓝灵粉从八方倒卷吸入丹田化作凝气风眼，周身浮现三枚高速旋转疾风羽纹。',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#172554', '#1d4ed8', '#60a5fa', '#bfdbfe', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (t < 0.14) {
            for (var k = 0; k < 4; k++) {
              var a = R.range(0, TAU), d = R.range(24, 46) * sK;
              var px = o.x + Math.cos(a) * d, py = o.y + Math.sin(a) * d;
              ps.spawn(P.STREAK, px, py, (o.x - px) * 8, (o.y - py) * 8, 0.12, R.pick([WHITE, C[3], C[2]]));
            }
          }
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'ice', badge: '凝气散·回蓝/攻速+10%' });
            for (var i = 0; i < 48; i++) {
              var aa = R.range(0, TAU), sp = R.range(60, 210) * sK;
              ps.spawn(P.MOTE, o.x, o.y, Math.cos(aa) * sp, Math.sin(aa) * sp - 20, R.range(0.18, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(1.0, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          // 四臂向心旋转气涡旋臂
          for (var arm = 0; arm < 4; arm++) {
            var prev = null;
            for (var s = 0; s <= 10; s++) {
              var q = s / 10, ang = t * 13 + (arm * TAU) / 4 + q * 2.1;
              var r = (32 * (1 - q) + 4) * sK * (1 - clamp(t / 0.16) * 0.25);
              var px = o.x + Math.cos(ang) * r, py = o.y + Math.sin(ang) * r * 0.72;
              if (prev) p.beam(prev[0], prev[1], px, py, (2.2 * (1 - q) + 0.8) * fk * sK, s > 6 ? WHITE : C[2], fk * 0.88);
              prev = [px, py];
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          // 三枚旋转的像素疾风蓝羽（象征攻速+10%）
          if (t >= 0.1) {
            for (var f = 0; f < 3; f++) {
              var a = t * 11 + (f * TAU) / 3;
              var fx = o.x + Math.cos(a) * 22 * sK, fy = o.y + Math.sin(a) * 14 * sK;
              drawHerbLeaf(p, fx, fy, 10 * sK, a + Math.PI * 0.5, C, fk);
            }
            if (t < 0.24) flare(p, o.x, o.y, 24 * sK * (1 - (t - 0.1) / 0.14), 1 - (t - 0.1) / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#172554', '#2563eb', '#60a5fa', '#bfdbfe', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { band(p, anc.x, anc.footY, anc.w * 0.56, 0.22, 1.5, 0.58, C, function (g) { return Math.sin(g) < 0; }); },
        draw: function (p, t, anc) {
          for (var i = 0; i < 3; i++) {
            var a = t * 4.5 + (i * TAU) / 3;
            drawHerbLeaf(p, anc.x + Math.cos(a) * anc.w * 0.5, anc.y + Math.sin(a) * 9, 6, a + 1.5, C, 0.84);
          }
        },
      };
    },
  });

  // =========================================================================
  // 5. 黄芽丹（二阶丹 · 黄芽初生生机绵绵 · 三株破土鎏金嫩芽 + 鎏金圆丹护盾）
  // =========================================================================
  FX.register({
    id: 'item.huangya-pill',
    category: 'pill',
    buffLabel: '黄芽丹·润脉',
    name: '黄芽丹',
    subtitle: '二阶大药 · 鎏金嫩芽破土润脉',
    element: 'wood',
    elementLabel: '鎏金嫩芽丹',
    targetMode: 'self',
    glyph: '芽',
    accent: '#f59e0b',
    tags: ['三株破土鎏金嫩芽', '高光黄金仙丹', '高额回血减伤常驻'],
    desc: '黄芽初生，生机绵绵：脚下生机沃土骤然萌发三株舒展拔节的鎏金嫩芽，伴随高光黄金圆丹绽开护体生机金环！',
    duration: 0.56,
    create: function (env) {
      var G = fit(['#422006', '#ca8a04', '#f59e0b', '#fde047', '#ffffff'], 5);
      var L = fit(['#052e16', '#16a34a', '#84cc16', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[3], L[2], G[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 450, badge: '黄芽丹·润脉减伤' });
            lights.add(o.x, o.y, 64 * sK, G[2], 0.72, 0.28);
            for (var i = 0; i < 64; i++) {
              ps.spawn(i % 2 ? P.STAR : P.MOTE, o.x + R.range(-24, 24) * sK, o.footY - R.range(2, 26), R.range(-26, 26), -R.range(55, 165) * sK, R.range(0.2, 0.4), R.pick([WHITE, G[3], L[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          drawBaguaArray(p, o.x, o.footY, 26 * sK, 7 * sK, t * 4.5, G[2], G[3], fk * 0.88, 6);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          var grow = ease.outBack(clamp((t - 0.03) / 0.16));
          // 三株拔地生长的实体鎏金嫩芽幼苗！
          drawGoldenSprout(p, o.x - 15 * sK, o.footY, 26 * sK * grow, Math.sin(t * 14) * 0.5 - 0.4, L, fk);
          drawGoldenSprout(p, o.x + 15 * sK, o.footY, 26 * sK * grow, Math.cos(t * 14) * 0.5 + 0.4, L, fk);
          drawGoldenSprout(p, o.x, o.footY + 2, 34 * sK * grow, Math.sin(t * 12) * 0.3, G, fk);
          // 头顶悬浮的立体黄芽金丹
          if (t < 0.34) {
            var dk = 1 - smooth(0.22, 0.34, t);
            drawPixelPillOrb(p, o.x, o.headY - 10 * sK, 7.5 * sK * grow, G, dk, t * 16);
          }
          p.ring(o.x, o.y, (10 + 26 * ease.outCubic(clamp(t / 0.44))) * sK, 2.8 * fk, G[3], fk * 0.88);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
    createPersistent: function (env) {
      var L = fit(['#052e16', '#16a34a', '#84cc16', '#fde047', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.62, 5, t * 1.8, L[2], L[3], 0.68, 6); },
        draw: function (p, t, anc) {
          drawGoldenSprout(p, anc.x - anc.w * 0.44, anc.footY, 13, Math.sin(t * 4) * 0.4, L, 0.85);
          drawGoldenSprout(p, anc.x + anc.w * 0.44, anc.footY, 13, Math.cos(t * 4) * 0.4, L, 0.85);
        },
      };
    },
  });

  // =========================================================================
  // 6. 合气丹（二阶丹 · 吐纳六合引气归元 · 六合六向绯霞光梭合丹炸裂战意）
  // =========================================================================
  FX.register({
    id: 'item.heqi-pill',
    category: 'pill',
    buffLabel: '合气丹·吐纳',
    name: '合气丹',
    subtitle: '二阶灵丹 · 六合绯霞光梭合丹',
    element: 'water',
    elementLabel: '六合灵丹',
    targetMode: 'self',
    glyph: '合',
    accent: '#f472b6',
    tags: ['六合六向绯霞光梭', '合丹爆发锋芒', '回蓝增伤+15%'],
    desc: '吐纳六合，引气归元：天地四方六枚绯霞晶梭疾驰合聚于灵丹中心，炸开璀璨六芒增伤星环与吐纳霞光！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#500724', '#be185d', '#ec4899', '#f9a8d4', '#fef08a', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'void', badge: '合气丹·回蓝/伤害+15%' });
            lights.add(o.x, o.y, 68 * sK, C[2], 0.82, 0.28);
            for (var i = 0; i < 66; i++) {
              var a = R.range(0, TAU), sp = R.range(75, 255) * sK;
              ps.spawn(i % 2 ? P.STAR : P.STREAK, o.x, o.y, Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.16, 0.36), R.pick([WHITE, C[4], C[3], C[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          drawBaguaArray(p, o.x, o.footY, 26 * sK, 7 * sK, -t * 5, C[2], C[4], fk * 0.88, 6);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          // 0~0.16s：六合（6 个方向）绯霞晶梭高速向心汇入中央丹丸
          if (t < 0.17) {
            var q = ease.inQuad(clamp(t / 0.14));
            var dist = (38 * (1 - q) + 3) * sK;
            for (var i = 0; i < 6; i++) {
              var a = (i * TAU) / 6 + t * 5;
              var sx = o.x + Math.cos(a) * dist, sy = o.y + Math.sin(a) * dist;
              var tx = o.x + Math.cos(a) * (dist + 12 * sK), ty = o.y + Math.sin(a) * (dist + 12 * sK);
              p.beam(tx, ty, sx, sy, 2.8 * sK, C[3], 0.92);
              p.disc(sx, sy, 2.6 * sK, WHITE, 1);
            }
            drawPixelPillOrb(p, o.x, o.y, (4 + 4.5 * q) * sK, C, 1, t * 20);
          }
          // 0.14s 合丹爆发：六芒绯金战意星阵
          if (t >= 0.14) {
            var age = t - 0.14, k = clamp(age / 0.4), ek = 1 - k;
            var r = (10 + 26 * ease.outCubic(k)) * sK;
            for (var tri = 0; tri < 2; tri++) {
              var base = age * 3 + tri * (Math.PI / 3);
              for (var e = 0; e < 3; e++) {
                var a0 = base + (e * TAU) / 3, a1 = base + ((e + 1) * TAU) / 3;
                p.line(o.x + Math.cos(a0) * r, o.y + Math.sin(a0) * r, o.x + Math.cos(a1) * r, o.y + Math.sin(a1) * r, tri === 0 ? C[4] : C[2], ek);
              }
            }
            if (age < 0.16) flare(p, o.x, o.y, 32 * sK * (1 - age / 0.16), 1 - age / 0.16, C);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#500724', '#be185d', '#ec4899', '#f9a8d4', '#ffffff'], 5);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) { drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.6, 5, -t * 2, C[2], C[3], 0.7, 6); },
        draw: function (p, t, anc) {
          for (var i = 0; i < 3; i++) {
            var a = t * 4 + (i * TAU) / 3;
            sparkle(p, anc.x + Math.cos(a) * anc.w * 0.54, anc.y + Math.sin(a) * 12, 3.5, WHITE, C[2], 0.85);
          }
        },
      };
    },
  });

  // =========================================================================
  // 7. 回元散（急救散剂 · 活血回元立济危急 300% 瞬回 · 碧红急救圣十字气爆）
  // =========================================================================
  FX.register({
    id: 'item.huiyuan-powder',
    category: 'pill',
    name: '回元散',
    subtitle: '一阶救急 · 300% 活血回元圣十字',
    element: 'wood',
    elementLabel: '救急药散',
    targetMode: 'self',
    glyph: '回',
    accent: '#34d399',
    tags: ['立济危急圣十字', '赤翠活血药浪', '300% 瞬回气血'],
    desc: '活血回元，立济危急：残血瞬间爆开耀眼碧翠立济圣十字与活血赤绿药浪，立即按 300% 气血回复量抢救伤势！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#022c22', '#059669', '#34d399', '#a7f3d0', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.06) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 420, badge: '回元散 · 300%瞬回' });
            lights.add(o.x, o.y, 72 * sK, C[2], 0.9, 0.28);
            for (var i = 0; i < 68; i++) {
              var a = R.range(0, TAU), sp = R.range(70, 250) * sK;
              ps.spawn(i % 2 ? P.STAR : P.MOTE, o.x, o.y, Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.18, 0.38), R.pick([WHITE, C[3], C[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var u = clamp(t / 0.48), fk = 1 - u;
          band(p, o.x, o.footY, (10 + 34 * ease.outCubic(u)) * sK, 0.24, 4.5 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, u < 0.25);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.32, 0.56, t), sc = ease.outBack(clamp(t / 0.12));
          // 巨大发光实体像素回元圣十字（双层外绿内白）
          var cw = 18 * sK * sc, ch = 22 * sK * sc, tk = 4.5 * sK * sc;
          p.poly([[o.x - tk, o.y - ch], [o.x + tk, o.y - ch], [o.x + tk, o.y + ch], [o.x - tk, o.y + ch]], C[2], fk * 0.9);
          p.poly([[o.x - cw, o.y - tk], [o.x + cw, o.y - tk], [o.x + cw, o.y + tk], [o.x - cw, o.y + tk]], C[2], fk * 0.9);
          p.beam(o.x, o.y - ch * 0.85, o.x, o.y + ch * 0.85, tk * 0.8, WHITE, fk);
          p.beam(o.x - cw * 0.85, o.y, o.x + cw * 0.85, o.y, tk * 0.8, WHITE, fk);
          if (t < 0.24) flare(p, o.x, o.y, 30 * sK * (1 - t / 0.24), 1 - t / 0.24, C);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 8. 续脉膏（急救玉膏 · 续筋接脉生机勃发 400% 瞬回 · 任督六穴经脉逐一点亮贯顶）
  // =========================================================================
  FX.register({
    id: 'item.xumai-balm',
    category: 'pill',
    name: '续脉膏',
    subtitle: '一阶救急 · 任督六穴经脉贯通',
    element: 'wood',
    elementLabel: '续脉玉膏',
    targetMode: 'self',
    glyph: '续',
    accent: '#10b981',
    tags: ['经脉六穴逐一点亮', '翠金奇经贯顶流', '400% 瞬回气血'],
    desc: '续筋接脉，生机勃发：翠金膏华自丹田一路点亮周身六大经脉穴位与两侧奇经八脉，瞬间贯顶大额回生！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#022c22', '#047857', '#10b981', '#fef08a', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      // 六大经脉穴位坐标（自下丹田至百会及左右肩腕脉）
      var nodes = [
        [o.x, o.footY - 6 * sK],
        [o.x, o.y + 6 * sK],
        [o.x - 13 * sK, o.y],
        [o.x + 13 * sK, o.y],
        [o.x, o.y - 8 * sK],
        [o.x, o.headY - 4 * sK],
      ];
      var edges = [[0, 1], [1, 2], [1, 3], [1, 4], [2, 4], [3, 4], [4, 5]];
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.1) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 560, badge: '续脉膏 · 400%瞬回' });
            lights.add(o.x, o.y, 58 * sK, C[2], 0.45, 0.26);
            for (var i = 0; i < 72; i++) {
              var nd = nodes[i % nodes.length], a = R.range(0, TAU), sp = R.range(50, 210) * sK;
              ps.spawn(P.STAR, nd[0], nd[1], Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.18, 0.38), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          band(p, o.x, o.footY, (10 + 32 * ease.outCubic(clamp(t / 0.45))) * sK, 0.24, 4.0 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t);
          var litProg = clamp(t / 0.16);
          // 逐段点亮的翠金经脉通路
          for (var e = 0; e < edges.length; e++) {
            var a = nodes[edges[e][0]], b = nodes[edges[e][1]];
            var segT = clamp((litProg * edges.length - e * 0.65) / 1.0);
            if (segT <= 0) continue;
            var ex = a[0] + (b[0] - a[0]) * segT, ey = a[1] + (b[1] - a[1]) * segT;
            p.beam(a[0], a[1], ex, ey, 3.2 * fk * sK, function (uu, vv) { return vv < 0.45 ? WHITE : C[2]; }, fk);
          }
          // 六大经脉星芒穴位依次爆亮
          for (var i = 0; i < nodes.length; i++) {
            var nk = clamp((litProg * 6 - i * 0.7));
            if (nk <= 0) continue;
            var nd = nodes[i];
            p.disc(nd[0], nd[1], (3.2 + 2.2 * nk) * sK * fk, C[3], fk);
            sparkle(p, nd[0], nd[1], 7 * sK * fk * nk, WHITE, C[2], fk);
          }
          if (t >= 0.14 && t < 0.34) flare(p, o.x, o.headY - 4 * sK, 28 * sK * (1 - (t - 0.14) / 0.2), 1 - (t - 0.14) / 0.2, C);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 9. 大还丹（二阶圣药 · 丹火归真起死回生 500% 瞬回 · 丹火赤金巨丹 + 9 瓣起死回生圣莲）
  // =========================================================================
  FX.register({
    id: 'item.dahuan-pill',
    category: 'pill',
    name: '大还丹',
    subtitle: '二阶圣药 · 丹火赤丹九瓣金莲',
    element: 'wood',
    elementLabel: '起死回生丹',
    targetMode: 'self',
    glyph: '还',
    accent: '#fbbf24',
    tags: ['丹火缠绕赤金巨丹', '九瓣金翠起死回生莲', '500% 绝境回生'],
    desc: '丹火归真，起死回生：熊熊真火淬炼的赤金大还丹凌空碎裂，脚下盛放巨大九瓣金翠圣莲并冲起回生光柱！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#451a03', '#b45309', '#f59e0b', '#fde047', '#ffffff'], 5);
      var F = fit(['#450a0a', '#dc2626', '#f97316', '#fde047', '#ffffff'], 5);
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.1;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[3], H[2], F[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.11) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.024, shake: 0.14, amp: 3.4, targetIds: [o.id], skin: 'heal', heal: 780, badge: '大还丹 · 起死回生' });
            lights.add(o.x, o.y, 84 * sK, G[2], 0.95, 0.32);
            for (var i = 0; i < 82; i++) {
              var a = R.range(0, TAU), rr = R.range(4, 24) * sK;
              ps.spawn(i % 2 ? P.STAR : P.MOTE, o.x + Math.cos(a) * rr, o.footY - R.range(2, 24), Math.cos(a) * 45, -R.range(70, 210) * sK, R.range(0.2, 0.42), R.pick([WHITE, G[3], H[2], F[2]]), R.range(1.0, 2.4));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          // 脚下巨大 9 瓣赤金翠玉起死回生圣莲！
          if (t >= 0.08) {
            var open = ease.outBack(clamp((t - 0.08) / 0.16));
            drawPixelLotus(p, o.x, o.footY - 2, 30 * sK, 11 * sK, 9, t * 2.2, G, fk, open);
            drawPixelLotus(p, o.x, o.footY - 5, 20 * sK, 7.5 * sK, 9, -t * 2.8, H, fk * 0.92, open);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          // 前段：熊熊丹火包裹的立体赤金大还丹悬顶降临
          if (t < 0.16) {
            var dk = 1 - smooth(0.11, 0.16, t);
            var dy = o.headY - 12 * sK + ease.inQuad(clamp(t / 0.12)) * 18 * sK;
            drawFlame(p, o.x, dy + 4 * sK, 9 * sK, 20 * sK, F, t * 22, dk, 1);
            drawPixelPillOrb(p, o.x, dy, 9.5 * sK, G, dk, t * 18);
          }
          // 爆发：贯天金翠回生圣柱
          if (t >= 0.11) {
            var age = t - 0.11, bk = 1 - clamp(age / 0.44);
            var colH = 66 * sK * ease.outCubic(Math.min(1, age * 6));
            p.beam(o.x, o.footY, o.x, o.footY - colH, (10 * bk + 1.5) * sK, function (uu, vv) { return vv < 0.45 ? WHITE : (vv < 0.72 ? G[3] : H[2]); }, bk * 0.88);
            if (age < 0.18) flare(p, o.x, o.y, 38 * sK * (1 - age / 0.18), 1 - age / 0.18, G);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 10. 玄元丹（三阶极品 · 玄元固本生机长存 · 立体六角玄武龟甲晶盾 + 翠金固元丹气）
  // =========================================================================
  FX.register({
    id: 'item.xuanyuan-pill',
    category: 'pill',
    buffLabel: '玄元丹·固元',
    name: '玄元丹',
    subtitle: '三阶极品 · 玄武龟甲晶盾固元',
    element: 'wood',
    elementLabel: '三阶固元丹',
    targetMode: 'self',
    glyph: '玄',
    accent: '#22c55e',
    tags: ['六角玄武龟甲晶盾', '三阶翠金宝丹', '37.5%减伤常驻'],
    desc: '玄元固本，生机长存：三阶玄元宝丹化开，周身铸就坚实厚重的六角蜂巢玄武龟甲晶盾，提供高额回血与 37.5% 减伤！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#052e16', '#15803d', '#22c55e', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.1;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.09) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', heal: 880, badge: '玄元丹·固元37.5%减伤' });
            lights.add(o.x, o.y, 76 * sK, C[2], 0.86, 0.3);
            for (var i = 0; i < 72; i++) {
              var a = R.range(0, TAU), sp = R.range(60, 220) * sK;
              ps.spawn(P.STAR, o.x, o.y, Math.cos(a) * sp, Math.sin(a) * sp - 40, R.range(0.18, 0.4), R.pick([WHITE, C[3], C[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          drawBaguaArray(p, o.x, o.footY, 28 * sK, 7.5 * sK, t * 4, C[2], C[3], fk * 0.9, 8);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t), sc = ease.outBack(clamp(t / 0.14));
          // 立体实体六角玄武龟甲晶盾展开！
          drawTurtleHexShield(p, o.x, o.y, 24 * sK * sc, C, fk);
          // 围绕盾缘公转的 3 颗三阶玄元宝丹
          for (var i = 0; i < 3; i++) {
            var a = t * 8 + (i * TAU) / 3;
            drawPixelPillOrb(p, o.x + Math.cos(a) * 24 * sK * sc, o.y + Math.sin(a) * 24 * sK * sc, 4.2 * sK, C, fk, t * 14);
          }
          if (t >= 0.09 && t < 0.26) flare(p, o.x, o.y, 32 * sK * (1 - (t - 0.09) / 0.17), 1 - (t - 0.09) / 0.17, C);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#052e16', '#15803d', '#22c55e', '#fde047', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) { drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.65, 5.5, t * 1.6, C[2], C[3], 0.72, 8); },
        draw: function (p, t, anc) {
          drawTurtleHexShield(p, anc.x, anc.y, Math.min(18, anc.w * 0.55), C, 0.42 + 0.14 * Math.sin(t * 3.5));
        },
      };
    },
  });

  // =========================================================================
  // 11. 培元丹（三阶极品 · 培元归海真元澎湃 · 星蓝沧海波涛归流旋涡 + 紫金锋芒）
  // =========================================================================
  FX.register({
    id: 'item.peiyuan-pill',
    category: 'pill',
    buffLabel: '培元丹·归海',
    name: '培元丹',
    subtitle: '三阶极品 · 百川归海星潮增伤',
    element: 'water',
    elementLabel: '三阶归海丹',
    targetMode: 'self',
    glyph: '培',
    accent: '#818cf8',
    tags: ['星蓝沧海潮汐漩涡', '紫金真元浪峰', '回蓝+25%伤害常驻'],
    desc: '培元归海，真元澎湃：脚下化作浩渺星蓝灵海，四周波涛百川归海狂涌入体，绽出紫金星芒增伤 25%！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#0f172a', '#3730a3', '#6366f1', '#38bdf8', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.1;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.09) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'ice', badge: '培元丹·归海+25%伤害' });
            lights.add(o.x, o.y, 78 * sK, C[3], 0.9, 0.3);
            for (var i = 0; i < 76; i++) {
              var a = R.range(0, TAU), sp = R.range(65, 250) * sK;
              ps.spawn(i % 2 ? P.STAR : P.STREAK, o.x + R.range(-18, 18) * sK, o.footY - R.range(2, 24), Math.cos(a) * sp * 0.6, -R.range(70, 210) * sK, R.range(0.18, 0.4), R.pick([WHITE, C[4], C[3], C[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          // 脚下旋转星辰灵海大漩涡
          for (var ring = 0; ring < 3; ring++) {
            var r = (14 + ring * 10) * sK * ease.outCubic(clamp(t / 0.16));
            band(p, o.x, o.footY, r, 0.25, (3.6 - ring * 0.7) * fk, fk * 0.9, C, function (g) { return Math.sin(g) < 0; });
          }
          // 两侧翻涌拍向中心的沧海波涛弧浪
          for (var side = -1; side <= 1; side += 2) {
            var waveX = o.x + side * (30 - 16 * ease.outCubic(clamp(t / 0.22))) * sK;
            p.poly([
              [waveX + side * 10 * sK, o.footY],
              [waveX, o.footY - 26 * sK * fk],
              [waveX - side * 8 * sK, o.footY - 14 * sK * fk],
              [waveX - side * 4 * sK, o.footY],
            ], C[2], fk * 0.85);
            p.line(waveX, o.footY - 26 * sK * fk, waveX - side * 8 * sK, o.footY - 14 * sK * fk, WHITE, fk);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          // 三阶紫金培元宝丹 + 四向八角星海锋芒
          drawPixelPillOrb(p, o.x, o.headY - 10 * sK, 7.5 * sK * ease.outBack(clamp(t / 0.12)), C, fk, t * 18);
          for (var k = 0; k < 4; k++) {
            var a = t * 5 + (k * Math.PI) / 2;
            var r1 = (18 + 14 * ease.outCubic(clamp(t / 0.3))) * sK;
            p.beam(o.x, o.y, o.x + Math.cos(a) * r1, o.y + Math.sin(a) * r1 * 0.6, 2.2 * fk * sK, k % 2 ? C[4] : C[3], fk * 0.85);
          }
          if (t >= 0.09 && t < 0.25) flare(p, o.x, o.y, 32 * sK * (1 - (t - 0.09) / 0.16), 1 - (t - 0.09) / 0.16, C);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#0f172a', '#4338ca', '#818cf8', '#38bdf8', '#fde047', '#ffffff'], 6);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) { drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.66, 5.5, t * 2.2, C[2], C[3], 0.76, 8); },
        draw: function (p, t, anc) {
          for (var i = 0; i < 4; i++) {
            var a = t * 3.8 + (i * TAU) / 4;
            p.circle(anc.x + Math.cos(a) * anc.w * 0.55, anc.y + Math.sin(a) * 11, 1.8, i % 2 ? C[4] : C[3], 0.9);
          }
        },
      };
    },
  });

  // =========================================================================
  // 12. 九转还灵丹（三阶绝品 · 九转回春绝处逢生 600% 瞬回 · 九颗仙丹九宫旋合 + 双层圣莲华盖）
  // =========================================================================
  FX.register({
    id: 'item.jiuzhuan-pill',
    category: 'pill',
    name: '九转还灵丹',
    subtitle: '三阶绝品 · 九丹九宫旋合双莲华盖',
    element: 'wood',
    elementLabel: '九转仙丹',
    targetMode: 'self',
    glyph: '九',
    accent: '#fde047',
    tags: ['九颗金碧仙丹九宫旋合', '双层逆旋九转圣莲', '华盖天光 600% 绝处逢生'],
    desc: '九转回春，绝处逢生：九颗立体金碧仙丹沿九宫螺旋轨道疾速聚顶融合，引爆双层九转圣莲与金翠华盖天光柱！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#422006', '#ca8a04', '#eab308', '#fef08a', '#ffffff'], 5);
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#bbf7d0', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[3], H[2], G[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.03, shake: 0.18, amp: 4.2, targetIds: [o.id], skin: 'heal', heal: 1120, badge: '九转还灵 · 绝处逢生' });
            lights.add(o.x, o.y, 92 * sK, G[3], 1.0, 0.34);
            for (var i = 0; i < 96; i++) {
              var a = R.range(0, TAU), rr = R.range(4, 28) * sK;
              ps.spawn(i % 2 ? P.STAR : P.MOTE, o.x + Math.cos(a) * rr, o.footY - R.range(2, 28), Math.cos(a) * 55, -R.range(80, 235) * sK, R.range(0.22, 0.44), R.pick([WHITE, G[3], H[2], G[2]]), R.range(1.0, 2.5));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.38, 0.58, t);
          if (t >= 0.11) {
            var open = ease.outBack(clamp((t - 0.11) / 0.15));
            drawBaguaArray(p, o.x, o.footY, 34 * sK * open, 9 * sK, t * 5, G[2], WHITE, fk * 0.92, 8);
            // 双层逆旋九转圣莲
            drawPixelLotus(p, o.x, o.footY - 2, 32 * sK, 12 * sK, 9, t * 2.5, G, fk, open);
            drawPixelLotus(p, o.x, o.footY - 6, 22 * sK, 8 * sK, 9, -t * 3.2, H, fk * 0.95, open);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.38, 0.58, t);
          // 0~0.16s：九颗高光金碧仙丹按九宫螺旋疾速收束聚顶！
          if (t < 0.17) {
            var q = ease.inQuad(clamp(t / 0.14));
            var r = (34 * (1 - q) + 2) * sK;
            for (var i = 0; i < 9; i++) {
              var a = t * 20 + (i * TAU) / 9;
              var px = o.x + Math.cos(a) * r, py = o.y - 6 * sK + Math.sin(a) * r * 0.65;
              var tx = o.x + Math.cos(a - 0.5) * (r + 4 * sK), ty = o.y - 6 * sK + Math.sin(a - 0.5) * (r + 4 * sK) * 0.65;
              p.line(tx, ty, px, py, i % 2 ? G[3] : H[2], 0.85);
              drawPixelPillOrb(p, px, py, (3.8 + 1.2 * q) * sK, i % 2 ? G : H, 1, t * 18);
            }
          }
          // 0.14s 爆开九转天光华盖 + 冲天圣柱
          if (t >= 0.14) {
            var age = t - 0.14, bk = 1 - clamp(age / 0.44), open = ease.outBack(clamp(age / 0.12));
            var colH = 74 * sK * ease.outCubic(Math.min(1, age * 6));
            p.beam(o.x, o.footY, o.x, o.footY - colH, (12 * bk + 2) * sK, function (uu, vv) { return vv < 0.45 ? WHITE : (vv < 0.72 ? G[3] : H[2]); }, bk * 0.9);
            // 头顶祥瑞金碧华盖伞盖虚影
            var capY = o.headY - 18 * sK;
            p.poly([
              [o.x - 26 * sK * open, capY + 5 * sK],
              [o.x - 14 * sK * open, capY - 4 * sK],
              [o.x, capY - 9 * sK],
              [o.x + 14 * sK * open, capY - 4 * sK],
              [o.x + 26 * sK * open, capY + 5 * sK],
            ], G[2], bk * 0.88);
            p.line(o.x - 26 * sK * open, capY + 5 * sK, o.x + 26 * sK * open, capY + 5 * sK, WHITE, bk);
            if (age < 0.2) flare(p, o.x, o.y, 42 * sK * (1 - age / 0.2), 1 - age / 0.2, G);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });
})(window);
