/**
 * 18 · 内功心法周天异象全集（S 级像素体渲染重铸版 · 全部 16 门 T1/T2/T3 心法）
 * 严格对照 config/game-data/abilities/internal_abilities.json 原著诗句与真实被动逐门定制，彻底告别单调竖线！
 * 全员支持 <= 0.56s 入战异象爆发 + 周天护体常驻循环双态。
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var drawBaguaArray = FX.drawBaguaArray, drawPixelLotus = FX.drawPixelLotus, drawTaijiDisc = FX.drawTaijiDisc;
  var drawFlame = FX.drawFlame, drawPixelSword = FX.drawPixelSword, drawTalismanPaper = FX.drawTalismanPaper;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  // =========================================================================
  // 心法专属实体像素原语
  // =========================================================================

  /** 像素实体「蛮牛双弯角气势虚影」（蛮牛劲） */
  function drawOxHorns(p, cx, cy, span, pal, a) {
    if (a <= 0.02) return;
    for (var s = -1; s <= 1; s += 2) {
      var x0 = cx + s * span * 0.25, y0 = cy + span * 0.12;
      var x1 = cx + s * span * 0.85, y1 = cy - span * 0.1;
      var x2 = cx + s * span * 0.62, y2 = cy - span * 0.72;
      p.poly([[x0, y0 - 3], [x1, y1 - 3], [x2, y2], [x1 - s * 4, y1 + 4], [x0, y0 + 3]], pal[2], a * 0.94);
      p.line(x0, y0 - 3, x1, y1 - 3, pal[3], a);
      p.line(x1, y1 - 3, x2, y2, WHITE, a);
    }
    p.disc(cx, cy + span * 0.12, span * 0.24, pal[1], a * 0.85);
  }

  /** 像素实体「飞燕双翼剪影」（飞燕功） */
  function drawSwallow(p, x, y, dir, flap, pal, a, s) {
    if (a <= 0.02) return;
    var wy = Math.sin(flap) * 5 * s;
    p.poly([[x + dir * 6 * s, y], [x, y - 2 * s], [x - dir * 8 * s, y - 3 * s], [x - dir * 4 * s, y], [x - dir * 8 * s, y + 3 * s], [x, y + 2 * s]], WHITE, a);
    p.poly([[x + dir * 1 * s, y - 1 * s], [x - dir * 3 * s, y - 7 * s + wy], [x - dir * 5 * s, y - 1 * s]], pal[2], a * 0.92);
    p.poly([[x + dir * 1 * s, y + 1 * s], [x - dir * 3 * s, y + 7 * s - wy], [x - dir * 5 * s, y + 1 * s]], pal[2], a * 0.92);
  }

  /** 像素实体「立体内视天目」（存神诀） */
  function drawMindEye(p, cx, cy, rx, ry, pal, a) {
    if (a <= 0.02) return;
    p.poly([[cx - rx, cy], [cx - rx * 0.4, cy - ry], [cx + rx * 0.4, cy - ry], [cx + rx, cy], [cx + rx * 0.4, cy + ry], [cx - rx * 0.4, cy + ry]], pal[0], a * 0.9);
    p.line(cx - rx, cy, cx, cy - ry, WHITE, a); p.line(cx, cy - ry, cx + rx, cy, pal[2], a);
    p.line(cx - rx, cy, cx, cy + ry, pal[2], a); p.line(cx, cy + ry, cx + rx, cy, pal[2], a);
    p.circle(cx, cy, ry * 0.72, pal[2], a);
    p.disc(cx, cy, ry * 0.36, WHITE, a);
  }

  /** 像素实体「三峰镇元古岳」（玄岳镇元经） */
  function drawZhenyuanPeak(p, cx, footY, w, h, pal, a) {
    if (a <= 0.02) return;
    p.poly([[cx - w * 0.85, footY], [cx - w * 0.45, footY - h * 0.65], [cx - w * 0.05, footY]], pal[1], a * 0.9);
    p.poly([[cx + w * 0.05, footY], [cx + w * 0.45, footY - h * 0.6], [cx + w * 0.85, footY]], pal[1], a * 0.9);
    p.poly([[cx - w * 0.52, footY], [cx, footY - h], [cx, footY]], pal[2], a);
    p.poly([[cx, footY], [cx, footY - h], [cx + w * 0.52, footY]], pal[1], a * 0.94);
    p.line(cx, footY - h, cx - w * 0.52, footY, pal[3], a);
  }

  /** 像素实体「九霄御风大羽翼」（乘风御虚经） */
  function drawSkyWings(p, cx, cy, span, flap, pal, a) {
    if (a <= 0.02) return;
    for (var s = -1; s <= 1; s += 2) {
      for (var f = 0; f < 4; f++) {
        var ang = -0.25 - f * 0.28 + flap * 0.14;
        var len = span * (1 - f * 0.15);
        var ex = cx + s * Math.cos(ang) * len, ey = cy + Math.sin(ang) * len;
        var mx = cx + s * Math.cos(ang - 0.16) * len * 0.58, my = cy + Math.sin(ang - 0.16) * len * 0.58;
        var nx = cx + s * Math.cos(ang + 0.16) * len * 0.46, ny = cy + Math.sin(ang + 0.16) * len * 0.46;
        p.poly([[cx + s * 4, cy], [mx, my], [ex, ey], [nx, ny]], f < 2 ? pal[2] : pal[1], a * 0.92);
        p.line(cx + s * 4, cy, ex, ey, WHITE, a * 0.82);
      }
    }
  }

  function registerInternal(cfg) {
    FX.register({
      id: cfg.id,
      category: 'internal',
      persistentScope: 'internal',
      name: cfg.name,
      subtitle: cfg.sub,
      element: 'none',
      elementLabel: 'T' + cfg.tier + ' 心法周天',
      targetMode: 'self',
      glyph: cfg.glyph,
      accent: cfg.accent,
      tags: cfg.tags || ['入战周天异象', '双态周天常驻', 'T' + cfg.tier + ' 内功'],
      desc: cfg.desc,
      duration: 0.56,
      create: function (env) {
        var C = fit(cfg.pal, 4), R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
        var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
        var lights = new Lights(), t = 0, sent = false;
        return {
          duration: 0.56,
          countParticles: function () { return ps.list.length; },
          update: function (dt) {
            t += dt;
            if (!sent && t >= 0.08) {
              sent = true;
              env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: cfg.skin || 'gold', badge: '周天·' + cfg.name });
              lights.add(o.x, o.y, (46 + cfg.tier * 10) * sK, C[2], 0.52, 0.28);
              for (var i = 0; i < 42 + cfg.tier * 12; i++) {
                var a = R.range(0, TAU), rr = R.range(6, 26) * sK;
                ps.spawn(i % 2 ? P.STAR : P.MOTE, o.x + Math.cos(a) * rr, o.footY - R.range(2, 26), Math.cos(a) * 26, -R.range(45, 145) * sK, R.range(0.18, 0.38), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.1));
              }
            }
            ps.update(dt); lights.update(dt);
          },
          drawBack: function (p) {
            var k = clamp(t / 0.52), fk = 1 - smooth(0.34, 0.56, t);
            if (cfg.burstBack) cfg.burstBack(p, t, k, fk, o, C, sK);
            else drawBaguaArray(p, o.x, o.footY, (20 + cfg.tier * 4) * sK, 6.5 * sK, t * 4, C[2], WHITE, fk * 0.85, cfg.tier === 3 ? 8 : 6);
            ps.draw(p, 'back');
          },
          draw: function (p) {
            var k = clamp(t / 0.52), fk = 1 - smooth(0.34, 0.56, t);
            cfg.burstFront(p, t, k, fk, o, C, sK);
            ps.draw(p, 'front'); lights.draw(p);
          },
        };
      },
      createPersistent: function (env) {
        var C = fit(cfg.pal, 4);
        return {
          countParticles: function () { return 4 + cfg.tier; },
          drawBack: function (p, t, anc) {
            if (cfg.persistBack) cfg.persistBack(p, t, anc, C);
            else drawBaguaArray(p, anc.x, anc.footY, anc.w * (0.6 + cfg.tier * 0.05), 5.5, t * 1.4, C[1], C[2], 0.68, cfg.tier === 3 ? 8 : 6);
          },
          draw: function (p, t, anc) { cfg.persistFront(p, t, anc, C); },
        };
      },
    });
  }

  // ==================== T1 五门心法 ====================

  // 1. 吐纳功（一呼一吸气行周身 · 呼吸潮汐双轨丹田气流）
  registerInternal({
    id: 'ability.tuna-gong', name: '吐纳功', glyph: '纳', sub: '一阶心法 · 吐纳呼吸潮汐气环',
    accent: '#a7f3d0', skin: 'heal', pal: ['#064e3b', '#10b981', '#a7f3d0', '#ffffff'], tier: 1,
    desc: '一呼一吸，气行周身：清白碧绿真气随吐纳节律一涨一缩流转周身经脉！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      var breath = 0.72 + 0.38 * Math.sin(t * 16);
      p.ring(o.x, o.y, 18 * sK * breath, 2.4 * fk, C[2], fk);
      p.ring(o.x, o.y, 11 * sK / breath, 1.8 * fk, WHITE, fk * 0.9);
      for (var i = 0; i < 4; i++) {
        var a = t * 7 + (i * TAU) / 4;
        p.circle(o.x + Math.cos(a) * 18 * sK * breath, o.y + Math.sin(a) * 18 * sK * breath, 2.2 * sK, i % 2 ? WHITE : C[2], fk);
      }
    },
    persistFront: function (p, t, anc, C) {
      var b = 0.85 + 0.2 * Math.sin(t * 3.2);
      p.ring(anc.x, anc.y, anc.w * 0.52 * b, 1.3, C[2], 0.62);
    },
  });

  // 2. 蛮牛劲（力蛮如牛不尚机巧 · 实体蛮牛双弯角赤金气势虚影 + 震土浪）
  registerInternal({
    id: 'ability.manniu-jin', name: '蛮牛劲', glyph: '蛮', sub: '一阶心法 · 蛮牛双角奔腾气势',
    accent: '#ea580c', skin: 'gold', pal: ['#431407', '#c2410c', '#fb923c', '#fde047'], tier: 1,
    desc: '力蛮如牛，不尚机巧（物伤 +7.5 点）：头顶凝出赤褐鎏金蛮牛双角气势虚影，蛮力震裂脚下尘土！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      drawOxHorns(p, o.x, o.headY - 8 * sK, 24 * sK * ease.outBack(clamp(t / 0.14)), C, fk);
      band(p, o.x, o.footY, (12 + 24 * ease.outCubic(k)) * sK, 0.24, 4.0 * fk, fk, C, null, k < 0.25);
    },
    persistFront: function (p, t, anc, C) { drawOxHorns(p, anc.x, anc.headY - 7, 15, C, 0.88); },
  });

  // 3. 铁布衫（筋骨如铁刀枪不入 · 六角赤铜锁子铁壁护体）
  registerInternal({
    id: 'ability.tiebu-shan', name: '铁布衫', glyph: '铁', sub: '一阶心法 · 赤铜六角铁骨金壁',
    accent: '#d97706', skin: 'shield', pal: ['#291806', '#92400e', '#f59e0b', '#fef08a'], tier: 1,
    desc: '筋骨如铁，刀枪不入（物减 +7.5 点）：周身锻出双层六角赤铜锁子铁壁，闪烁精铁火花！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      var r = 23 * sK * ease.outBack(clamp(t / 0.14));
      var pts = [];
      for (var i = 0; i < 6; i++) { var a = (i * TAU) / 6 - Math.PI / 6; pts.push([o.x + Math.cos(a) * r, o.y + Math.sin(a) * r]); }
      p.poly(pts, C[0], fk * 0.52);
      for (var j = 0; j < 6; j++) {
        p.beam(pts[j][0], pts[j][1], pts[(j + 1) % 6][0], pts[(j + 1) % 6][1], 2.2 * fk, j % 2 ? C[3] : C[2], fk);
      }
      p.ring(o.x, o.y, r * 0.62, 2.0 * fk, C[3], fk * 0.85);
    },
    persistFront: function (p, t, anc, C) {
      var r = Math.max(anc.w, anc.h) * 0.54;
      drawBaguaArray(p, anc.x, anc.y, r, r * 0.92, -t * 0.9, C[2], C[3], 0.62, 6);
    },
  });

  // 4. 飞燕功（身轻如燕踏雪无痕 · 双青白飞燕环绕掠翔 + 雪花涟漪）
  registerInternal({
    id: 'ability.feiyan-gong', name: '飞燕功', glyph: '燕', sub: '一阶心法 · 双飞燕掠翔踏雪无痕',
    accent: '#67e8f9', skin: 'ice', pal: ['#083344', '#0891b2', '#67e8f9', '#ffffff'], tier: 1,
    desc: '身轻如燕，踏雪无痕（行速 +3.75 点）：两只银青飞燕剪影展翅绕身疾掠，步履轻盈无声！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      for (var i = 0; i < 2; i++) {
        var a = t * 11 + i * Math.PI;
        var x = o.x + Math.cos(a) * 24 * sK, y = o.y - 4 * sK + Math.sin(a) * 14 * sK;
        drawSwallow(p, x, y, -Math.sin(a) >= 0 ? 1 : -1, t * 32 + i * 2, C, fk, sK);
      }
    },
    persistFront: function (p, t, anc, C) {
      var a = t * 4.2;
      drawSwallow(p, anc.x + Math.cos(a) * anc.w * 0.58, anc.y + Math.sin(a) * 11, -Math.sin(a) >= 0 ? 1 : -1, t * 18, C, 0.9, 0.78);
    },
  });

  // 5. 清心诀（清心寡欲灵台空明 · 冰蓝澄澈八瓣玉莲镇灵台）
  registerInternal({
    id: 'ability.qingxin-jue', name: '清心诀', glyph: '清', sub: '一阶心法 · 灵台空明冰蓝玉莲',
    accent: '#93c5fd', skin: 'ice', pal: ['#172554', '#2563eb', '#93c5fd', '#ffffff'], tier: 1,
    desc: '清心寡欲，灵台空明（法伤 +7.5 点）：身周化作明镜水波，一朵冰蓝八瓣玉莲清静盛放！',
    burstBack: function (p, t, k, fk, o, C, sK) { drawPixelLotus(p, o.x, o.footY - 2, 24 * sK, 9 * sK, 8, t * 2, C, fk, ease.outBack(clamp(t / 0.14))); },
    burstFront: function (p, t, k, fk, o, C, sK) {
      drawPixelLotus(p, o.x, o.headY - 10 * sK, 14 * sK, 7 * sK, 6, -t * 3, C, fk * 0.9, ease.outBack(clamp(t / 0.14)));
    },
    persistBack: function (p, t, anc, C) { drawPixelLotus(p, anc.x, anc.footY - 2, anc.w * 0.62, 6.5, 8, t * 0.9, C, 0.72, 1); },
    persistFront: function (p, t, anc, C) { sparkle(p, anc.x, anc.headY - 9, 4.2, WHITE, C[2], 0.9); },
  });

  // ==================== T2 五门心法 ====================

  // 6. 焚血功（燃血为薪力可崩山 · 猩红黑芯焚血真火舌大环）
  registerInternal({
    id: 'ability.fenxue-gong', name: '焚血功', glyph: '焚', sub: '二阶心法 · 燃血为薪猩红真火环',
    accent: '#ef4444', skin: 'burn', pal: ['#2e050a', '#991b1b', '#ef4444', '#fde047'], tier: 2,
    desc: '燃血为薪，力可崩山（物伤 +15 点 / 战斗经验 -10 点）：脚下熊熊燃起五簇猩红黑芯焚血真火舌，血气沸腾！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      for (var f = -2; f <= 2; f++) drawFlame(p, o.x + f * 9 * sK, o.footY + 2, 5.5 * sK, (20 + (2 - Math.abs(f)) * 7) * sK, C, t * 20 + f * 1.5, fk, f + 4);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      p.ring(o.x, o.y, (10 + 26 * ease.outCubic(k)) * sK, 3.0 * fk, C[2], fk);
    },
    persistFront: function (p, t, anc, C) {
      drawFlame(p, anc.x - anc.w * 0.38, anc.footY + 1, 4.2, 16, C, t * 14, 0.85, 1);
      drawFlame(p, anc.x + anc.w * 0.38, anc.footY + 1, 4.2, 16, C, t * 14 + 2.5, 0.85, 2);
    },
  });

  // 7. 小周天功（气行任督周天不息 · 竖向任督二脉立体青金双轨大周天！）
  registerInternal({
    id: 'ability.xiaozhoutian-gong', name: '小周天功', glyph: '周', sub: '二阶心法 · 任督二脉立体纵环周天',
    accent: '#34d399', skin: 'heal', pal: ['#064e3b', '#059669', '#34d399', '#fde047'], tier: 2,
    desc: '气行任督，周天不息（双减伤各 +7.5 点）：青金真气沿任督二脉纵横双椭圆轨道疾速回旋，生生不息！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      // 任脉（纵向高椭圆）+ 督脉（斜向交叉椭圆）两颗流光真气珠绕周天运转！
      for (var orb = 0; orb < 2; orb++) {
        var tilt = orb === 0 ? 0.35 : -0.35, prev = null;
        for (var s = 0; s <= 18; s++) {
          var a = (s / 18) * TAU;
          var rx = 14 * sK * Math.cos(a), ry = 28 * sK * Math.sin(a);
          var px = o.x + rx * Math.cos(tilt) - ry * Math.sin(tilt);
          var py = o.y + rx * Math.sin(tilt) + ry * Math.cos(tilt);
          if (prev) p.line(prev[0], prev[1], px, py, orb === 0 ? C[2] : C[3], fk * 0.82);
          prev = [px, py];
        }
        var pa = t * 12 * (orb === 0 ? 1 : -1);
        var prx = 14 * sK * Math.cos(pa), pry = 28 * sK * Math.sin(pa);
        var bx = o.x + prx * Math.cos(tilt) - pry * Math.sin(tilt), by = o.y + prx * Math.sin(tilt) + pry * Math.cos(tilt);
        p.circle(bx, by, 3.6 * sK, orb === 0 ? WHITE : C[3], fk);
      }
    },
    persistFront: function (p, t, anc, C) {
      var a = t * 5;
      p.circle(anc.x + Math.cos(a) * 12, anc.y + Math.sin(a) * anc.h * 0.45, 2.2, WHITE, 0.92);
      p.circle(anc.x - Math.cos(a) * 12, anc.y - Math.sin(a) * anc.h * 0.45, 2.0, C[3], 0.88);
    },
  });

  // 8. 存神诀（存神内视万虑皆空 · 额前紫靛清明天目 + 冥想星环）
  registerInternal({
    id: 'ability.cunshen-jue', name: '存神诀', glyph: '神', sub: '二阶心法 · 紫靛内视天目照灵台',
    accent: '#a78bfa', skin: 'void', pal: ['#1e1b4b', '#6d28d9', '#a78bfa', '#ffffff'], tier: 2,
    desc: '存神内视，万虑皆空（法伤 +11.25 点）：眉心顶空骤现紫靛内视清明天目与双层星环，洞悉神识微芒！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      drawMindEye(p, o.x, o.headY - 12 * sK, 15 * sK * ease.outBack(clamp(t / 0.14)), 8 * sK * ease.outBack(clamp(t / 0.14)), C, fk);
      p.ring(o.x, o.y, (12 + 22 * ease.outCubic(k)) * sK, 2.2 * fk, C[2], fk);
    },
    persistFront: function (p, t, anc, C) { drawMindEye(p, anc.x, anc.headY - 10, 10, 5.2, C, 0.92); },
  });

  // 9. 炼精化气诀（炼精化气舍形求真 · 金碧太极双鱼丹炉旋化）
  registerInternal({
    id: 'ability.lianjing-huaqi-jue', name: '炼精化气诀', glyph: '炼', sub: '二阶心法 · 金碧太极炼精化气',
    accent: '#2dd4bf', skin: 'heal', pal: ['#042f2e', '#0d9488', '#2dd4bf', '#fde047'], tier: 2,
    desc: '炼精化气，舍形求真（修炼经验 +20 点）：身周凝出金碧双色实心太极圆盘旋转炼化精元归气！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      drawTaijiDisc(p, o.x, o.y, 20 * sK * ease.outBack(clamp(t / 0.14)), t * 9, C[3], C[0], C[2], fk * 0.9);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      for (var i = 0; i < 4; i++) {
        var a = t * 10 + (i * TAU) / 4;
        sparkle(p, o.x + Math.cos(a) * 24 * sK, o.y + Math.sin(a) * 18 * sK, 4.5 * sK * fk, WHITE, i % 2 ? C[3] : C[2], fk);
      }
    },
    persistBack: function (p, t, anc, C) { drawTaijiDisc(p, anc.x, anc.y, Math.min(16, anc.w * 0.48), t * 2, C[3], C[0], C[2], 0.56); },
    persistFront: function (p, t, anc, C) { sparkle(p, anc.x, anc.headY - 9, 4, WHITE, C[3], 0.88); },
  });

  // 10. 玄元一气功（玄元一气六合归真 · 六向金光聚中宫六合混元珠）
  registerInternal({
    id: 'ability.xuanyuan-yiqi-gong', name: '玄元一气功', glyph: '元', sub: '二阶上品 · 六合归真苍金混元珠',
    accent: '#fbbf24', skin: 'gold', pal: ['#422006', '#ca8a04', '#fbbf24', '#ffffff'], tier: 2,
    desc: '玄元一气，六合归真（全六维修炼效率 ×2）：天地六方苍金气柱向心合聚，化作璀璨混元一气宝珠！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      var r = (34 * (1 - ease.outCubic(clamp(t / 0.24))) + 6) * sK;
      for (var i = 0; i < 6; i++) {
        var a = (i * TAU) / 6 + t * 4;
        p.beam(o.x + Math.cos(a) * (r + 14 * sK), o.y + Math.sin(a) * (r + 14 * sK), o.x + Math.cos(a) * r, o.y + Math.sin(a) * r, 2.6 * fk * sK, C[2], fk);
      }
      p.circle(o.x, o.y, 9 * sK * ease.outBack(clamp(t / 0.14)), C[2], fk * 0.92);
      p.disc(o.x, o.y, 5 * sK, WHITE, fk);
    },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 6; i++) {
        var a = t * 2.5 + (i * TAU) / 6;
        p.circle(anc.x + Math.cos(a) * anc.w * 0.56, anc.y + Math.sin(a) * 12, 1.8, i % 2 ? WHITE : C[2], 0.9);
      }
    },
  });

  // ==================== T3 六门绝品心法 ====================

  // 11. 太白剑经（太白庚金凝百炼 · 六柄实体像素白金飞剑悬阵周天！）
  registerInternal({
    id: 'ability.taibai-jianjing', name: '太白剑经', glyph: '白', sub: '三阶绝品 · 六柄白金太白悬剑周天',
    accent: '#f8fafc', skin: 'gold', pal: ['#1e293b', '#64748b', '#e2e8f0', '#fde047'], tier: 3,
    desc: '太白庚金凝百炼，锋出无声斩虚空（物伤 +14 / 攻速 +6）：六柄实体白金庚金飞剑呈莲花剑阵环身公转！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      var sc = ease.outBack(clamp(t / 0.14)), r = 26 * sK * sc;
      for (var i = 0; i < 6; i++) {
        var a = t * 6.5 + (i * TAU) / 6;
        drawPixelSword(p, o.x + Math.cos(a) * r, o.y + Math.sin(a) * r * 0.72, 24 * sK, a + Math.PI * 0.5, C, fk, 1.0);
      }
      if (k < 0.3) flare(p, o.x, o.y, 28 * sK * (1 - k / 0.3), 1 - k / 0.3, C);
    },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 6; i++) {
        var a = t * 2.6 + (i * TAU) / 6;
        drawPixelSword(p, anc.x + Math.cos(a) * anc.w * 0.62, anc.y + Math.sin(a) * anc.h * 0.42, 15, a + Math.PI * 0.5, C, 0.92, 0.85);
      }
    },
  });

  // 12. 紫微洞玄经（紫微照灵台洞玄御九天 · 紫微帝星七斗星图 + 九天帝冠）
  registerInternal({
    id: 'ability.ziwei-dongxuan', name: '紫微洞玄经', glyph: '紫', sub: '三阶绝品 · 紫微帝星九天星盘',
    accent: '#c084fc', skin: 'void', pal: ['#1e0738', '#7e22ce', '#c084fc', '#fef08a'], tier: 3,
    desc: '紫微照灵台，洞玄御九天（法伤 +14 / 行速 +6）：璀璨紫微帝星北斗星图绕身流转，紫金星芒普照灵台！',
    burstFront: function (p, t, k, fk, o, C, sK) {
      var r = 28 * sK * ease.outBack(clamp(t / 0.14));
      var pts = [];
      for (var i = 0; i < 7; i++) {
        var a = t * 4 + (i * TAU) / 7;
        pts.push([o.x + Math.cos(a) * r, o.y + Math.sin(a) * r * 0.75]);
      }
      for (var j = 0; j < 7; j++) {
        var a0 = pts[j], a1 = pts[(j + 2) % 7];
        p.line(a0[0], a0[1], a1[0], a1[1], C[2], fk * 0.85);
        sparkle(p, a0[0], a0[1], 4.8 * sK * fk, WHITE, C[3], fk);
      }
      sparkle(p, o.x, o.headY - 12 * sK, 9 * sK * fk, WHITE, C[3], fk);
    },
    persistFront: function (p, t, anc, C) {
      var r = Math.max(anc.w, anc.h) * 0.56;
      for (var i = 0; i < 5; i++) {
        var a = t * 2 + (i * TAU) / 5;
        sparkle(p, anc.x + Math.cos(a) * r, anc.y + Math.sin(a) * anc.h * 0.44, 3.6, WHITE, i === 0 ? C[3] : C[2], 0.92);
      }
    },
  });

  // 13. 玄岳镇元经（玄岳镇坤元不动如山壑 · 背后三峰玄黄古岳 + 四悬岩公转）
  registerInternal({
    id: 'ability.xuanyue-zhenyuan', name: '玄岳镇元经', glyph: '岳', sub: '三阶绝品 · 三峰玄岳四悬岩镇坤',
    accent: '#d8a657', skin: 'shield', pal: ['#291806', '#92400e', '#d8a657', '#fef3c7'], tier: 3,
    desc: '玄岳镇坤元，不动如山壑（双减伤各 +10 / 反伤 +8）：背后拔起玄黄三峰镇元古岳，四块刻面巨岩环绕护身！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      drawBaguaArray(p, o.x, o.footY, 30 * sK, 8 * sK, t * 3, C[2], C[3], fk * 0.88, 8);
      drawZhenyuanPeak(p, o.x, o.footY, 36 * sK, 38 * sK * ease.outBack(clamp(t / 0.14)), C, fk * 0.94);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      for (var i = 0; i < 4; i++) {
        var a = t * 4.5 + (i * TAU) / 4, gx = o.x + Math.cos(a) * 26 * sK, gy = o.y + Math.sin(a) * 14 * sK;
        p.poly([[gx - 5 * sK, gy], [gx, gy - 5 * sK], [gx + 5 * sK, gy], [gx, gy + 5 * sK]], C[2], fk);
        p.dot(gx, gy - 2 * sK, WHITE, fk);
      }
    },
    persistBack: function (p, t, anc, C) { drawZhenyuanPeak(p, anc.x, anc.footY, anc.w * 1.05, anc.h * 0.72, C, 0.74); },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 4; i++) {
        var a = t * 1.6 + (i * TAU) / 4, gx = anc.x + Math.cos(a) * anc.w * 0.6, gy = anc.y + Math.sin(a) * 12;
        p.poly([[gx - 3.5, gy], [gx, gy - 3.5], [gx + 3.5, gy], [gx, gy + 3.5]], C[2], 0.9);
      }
    },
  });

  // 14. 黄庭经（黄庭内景守元和气血绵长岁不老 · 双层金翠内景玉莲 + 绵长灵带）
  registerInternal({
    id: 'ability.huangting-jing', name: '黄庭经', glyph: '庭', sub: '三阶绝品 · 黄庭内景金翠双莲',
    accent: '#4ade80', skin: 'heal', pal: ['#052e16', '#15803d', '#4ade80', '#fde047'], tier: 3,
    desc: '黄庭内景守元和，气血绵长岁不老（治疗 +18 / 冷却 +5）：脚下盛开金翠双层内景玉莲，丹田元和宝光绵绵不绝！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      var open = ease.outBack(clamp(t / 0.15));
      drawPixelLotus(p, o.x, o.footY - 2, 30 * sK, 11 * sK, 9, t * 2.2, C, fk, open);
      drawPixelLotus(p, o.x, o.footY - 6, 19 * sK, 7 * sK, 9, -t * 3, fit(['#422006', '#ca8a04', '#eab308', '#fef08a', '#ffffff'], 5), fk * 0.9, open);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      p.circle(o.x, o.y - 2 * sK, 8 * sK * fk, C[3], fk * 0.85);
      p.disc(o.x, o.y - 2 * sK, 4 * sK * fk, WHITE, fk);
    },
    persistBack: function (p, t, anc, C) { drawPixelLotus(p, anc.x, anc.footY - 2, anc.w * 0.7, 8, 9, t * 0.9, C, 0.8, 1); },
    persistFront: function (p, t, anc, C) { sparkle(p, anc.x, anc.y - 2, 4.8, WHITE, C[3], 0.9); },
  });

  // 15. 阴符经（观天之道执天之行符阵同源 · 实心墨金太极天枢盘 + 四旋转飞符！）
  registerInternal({
    id: 'ability.yinfu-jing', name: '阴符经', glyph: '符', sub: '三阶绝品 · 墨金太极四符归枢',
    accent: '#94a3b8', skin: 'void', pal: ['#0f172a', '#475569', '#cbd5e1', '#fde047'], tier: 3,
    desc: '观天之道，执天之行；符阵同源，万物归枢（符伤/阵伤各 +12 点）：实心墨金太极天枢大盘旋转，四张道家神符环身公转！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      drawTaijiDisc(p, o.x, o.y, 24 * sK * ease.outBack(clamp(t / 0.14)), t * 8, C[2], C[0], C[3], fk * 0.92);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      for (var i = 0; i < 4; i++) {
        var a = t * 6.5 + (i * TAU) / 4;
        var fx = o.x + Math.cos(a) * 26 * sK, fy = o.y + Math.sin(a) * 20 * sK;
        drawTalismanPaper(p, fx, fy, 6.5 * sK, 11 * sK, a + Math.PI * 0.5, hex('#1e293b'), hex('#fde047'), WHITE, C[3], fk);
      }
    },
    persistBack: function (p, t, anc, C) { drawTaijiDisc(p, anc.x, anc.y, Math.min(18, anc.w * 0.54), t * 1.8, C[2], C[0], C[3], 0.58); },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 2; i++) {
        var a = t * 2.8 + i * Math.PI;
        drawTalismanPaper(p, anc.x + Math.cos(a) * anc.w * 0.58, anc.y + Math.sin(a) * 12, 5, 8.5, a, hex('#1e293b'), hex('#fde047'), WHITE, C[3], 0.88);
      }
    },
  });

  // 16. 乘风御虚经（乘风破云霭御虚步九霄 · 浩荡青蓝九霄大羽翼 + 脚踏雪白云霭）
  registerInternal({
    id: 'ability.chengfeng-yuxu', name: '乘风御虚经', glyph: '风', sub: '三阶绝品 · 九霄风翼脚踏雪云',
    accent: '#38bdf8', skin: 'ice', pal: ['#082f49', '#0284c7', '#38bdf8', '#a7f3d0'], tier: 3,
    desc: '乘风破云霭，御虚步九霄（暴伤 +15 / 行速 +6）：背后舒展浩荡青蓝九霄御虚大羽翼，双足踏云扶摇！',
    burstBack: function (p, t, k, fk, o, C, sK) {
      drawSkyWings(p, o.x, o.y - 2 * sK, 38 * sK * ease.outBack(clamp(t / 0.14)), Math.sin(t * 24), C, fk);
    },
    burstFront: function (p, t, k, fk, o, C, sK) {
      // 脚踏翻卷雪白云霭
      p.disc(o.x, o.footY, 12 * sK, WHITE, fk * 0.85);
      p.disc(o.x - 11 * sK, o.footY + 2, 9 * sK, C[3], fk * 0.78);
      p.disc(o.x + 11 * sK, o.footY + 2, 9 * sK, C[3], fk * 0.78);
    },
    persistBack: function (p, t, anc, C) { drawSkyWings(p, anc.x, anc.y - 2, Math.max(26, anc.w * 0.78), Math.sin(t * 5.5), C, 0.82); },
    persistFront: function (p, t, anc, C) {
      p.disc(anc.x, anc.footY, 8, WHITE, 0.65);
      p.disc(anc.x - 8, anc.footY + 1, 6, C[3], 0.58);
      p.disc(anc.x + 8, anc.footY + 1, 6, C[3], 0.58);
    },
  });
})(window);
