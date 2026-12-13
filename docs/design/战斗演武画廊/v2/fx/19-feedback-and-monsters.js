/**
 * 19 · 普攻五式 · 妖兽三技 · 特质与追忆装备触发 · 通用暴击与生死反馈（S 级像素体渲染重铸版 · 14 项 · 全员 <= 0.58s）
 * 彻底淘汰直线普攻与简陋柱子：弯月刀弧着色器、血盆弧口实体獠牙、宽扇形龙息炎洪、三道弯爪弧痕、八芒真伤裂星、恶雷与星陨天降！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, PF = FX.PF, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, scorchFloor = FX.scorchFloor, unlight = FX.unlight;
  var drawFlame = FX.drawFlame, drawPixelLotus = FX.drawPixelLotus, drawPixelSword = FX.drawPixelSword;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  // =========================================================================
  // 共享 S 级弯月剑弧着色器（让每一式普攻都像真正的冷兵器剑弧！）
  // =========================================================================
  function drawSlashArc(p, cx, cy, r, thickness, aStart, aEnd, prog, pal, alpha) {
    if (alpha <= 0.02 || prog <= 0.02) return;
    var curEnd = aStart + (aEnd - aStart) * clamp(prog);
    var curStart = aStart + (aEnd - aStart) * clamp((prog - 0.72) * 1.35);
    var span = curEnd - curStart;
    if (Math.abs(span) < 0.05) return;
    var segs = 12, outer = [], inner = [];
    for (var i = 0; i <= segs; i++) {
      var u = i / segs, a = curStart + span * u;
      var taper = Math.sin(u * Math.PI);
      var w = thickness * (0.2 + 0.8 * taper);
      outer.push([cx + Math.cos(a) * (r + w * 0.55), cy + Math.sin(a) * (r + w * 0.55)]);
      inner.unshift([cx + Math.cos(a) * (r - w * 0.75), cy + Math.sin(a) * (r - w * 0.75)]);
    }
    p.poly(outer.concat(inner), pal[2], alpha * 0.92);
    // 锋利纯白外刃高光弧线
    for (var k = 1; k < outer.length; k++) {
      p.line(outer[k - 1][0], outer[k - 1][1], outer[k][0], outer[k][1], WHITE, alpha);
    }
  }

  /** 像素实体「弯月爪痕」（两头尖锐中间粗弧，用于巨猿震击） */
  function drawCurvedClaw(p, cx, cy, len, bend, ang, thickness, prog, pal, alpha) {
    if (alpha <= 0.02 || prog <= 0.02) return;
    var ca = Math.cos(ang), sa = Math.sin(ang), nx = -sa, ny = ca;
    var segs = 10, top = [], bot = [];
    for (var i = 0; i <= segs; i++) {
      var u = (i / segs) * clamp(prog);
      var s = (u - 0.5) * len;
      var curve = Math.sin(u * Math.PI) * bend;
      var mx = cx + ca * s + nx * curve, my = cy + sa * s + ny * curve;
      var w = thickness * Math.sin((i / segs) * Math.PI);
      top.push([mx + nx * w * 0.5, my + ny * w * 0.5]);
      bot.unshift([mx - nx * w * 0.5, my - ny * w * 0.5]);
    }
    p.poly(top.concat(bot), pal[2], alpha * 0.94);
    for (var k = 1; k < top.length; k++) p.line(top[k - 1][0], top[k - 1][1], top[k][0], top[k][1], WHITE, alpha * 0.9);
  }

  // =========================================================================
  // 1~5. 普攻五式连段（全弧形刀锋 / 实体刺剑，干脆利落 0.42~0.48s！）
  // =========================================================================
  var BASICS = [
    { id: 'basic.slash-1', name: '普攻·断岳斜劈', glyph: '劈', mode: 'downArc', accent: '#fde047', sub: '普攻第一式 · 银金弯月斜劈' },
    { id: 'basic.slash-2', name: '普攻·惊鸿逆撩', glyph: '撩', mode: 'upArc', accent: '#bae6fd', sub: '普攻第二式 · 寒锋弯月上挑' },
    { id: 'basic.thrust-3', name: '普攻·穿云疾刺', glyph: '刺', mode: 'thrust', accent: '#fef08a', sub: '普攻第三式 · 实体破风螺旋刺' },
    { id: 'basic.sweep-4', name: '普攻·残月横扫', glyph: '扫', mode: 'sweep', accent: '#7dd3fc', sub: '普攻第四式 · 广域残月横斩' },
    { id: 'basic.cross-5', name: '普攻·双绝交错', glyph: '绝', mode: 'cross', accent: '#fbbf24', sub: '普攻第五式 · 交叉双月绝斩' },
  ];

  BASICS.forEach(function (spec) {
    FX.register({
      id: spec.id,
      category: 'feedback',
      name: spec.name,
      subtitle: spec.sub,
      element: 'metal',
      elementLabel: '普攻招式',
      targetMode: 'single',
      glyph: spec.glyph,
      accent: spec.accent,
      tags: ['极速弧形刀锋', '银金剑气', '清脆火星'],
      desc: spec.sub + '：零拖泥带水的弯月像素刀锋与迸射火星。',
      duration: spec.mode === 'cross' ? 0.48 : 0.44,
      create: function (env) {
        var C = fit(['#1e293b', '#94a3b8', spec.accent, '#ffffff'], 4);
        var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.88 : 1.08;
        var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[2], C[1]] });
        var t = 0, sent = false;
        return {
          duration: spec.mode === 'cross' ? 0.48 : 0.44,
          countParticles: function () { return ps.list.length; },
          update: function (dt) {
            t += dt;
            if (!sent && t >= 0.05) {
              sent = true;
              env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.018, shake: 0.09, amp: 2.5, targetIds: [u.id], skin: 'gold', damage: Math.round(145 + R.range(-10, 20)) });
              for (var i = 0; i < 38; i++) {
                var a = (dir > 0 ? 0 : Math.PI) + R.range(-1.3, 1.3), sp = R.range(95, 310) * sK;
                ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 30, R.range(0.12, 0.3));
              }
            }
            ps.update(dt);
          },
          drawBack: function (p) { ps.draw(p, 'back'); },
          draw: function (p) {
            if (t >= 0.02 && t < 0.34) {
              var age = t - 0.02, fk = 1 - smooth(0.14, 0.32, age), pr = ease.outExpo(clamp(age / 0.08));
              if (spec.mode === 'thrust') {
                // 穿云疾刺：实体飞剑贯入 + 两圈螺旋破风气环！
                var sx = u.x - dir * 32 * sK, ex = u.x + dir * 16 * sK;
                var cx = sx + (ex - sx) * pr;
                drawPixelSword(p, cx, u.y, 34 * sK, dir > 0 ? 0 : Math.PI, C, fk, 1.05);
                for (var rr = 0; rr < 2; rr++) {
                  var rx = u.x - dir * (12 - rr * 14) * sK;
                  p.ring(rx, u.y, (6 + 9 * pr) * sK, 1.8 * fk, rr === 0 ? WHITE : C[2], fk * 0.85);
                }
              } else if (spec.mode === 'downArc') {
                drawSlashArc(p, u.x - dir * 10 * sK, u.y + 4 * sK, 26 * sK, 8.5 * sK, dir > 0 ? -1.45 : -1.7, dir > 0 ? 0.95 : -4.1, pr, C, fk);
              } else if (spec.mode === 'upArc') {
                drawSlashArc(p, u.x - dir * 10 * sK, u.y - 2 * sK, 26 * sK, 8.0 * sK, dir > 0 ? 1.35 : 1.8, dir > 0 ? -1.15 : 4.3, pr, C, fk);
              } else if (spec.mode === 'sweep') {
                drawSlashArc(p, u.x - dir * 14 * sK, u.y, 32 * sK, 10.0 * sK, dir > 0 ? -1.2 : 1.95, dir > 0 ? 1.2 : 4.35, pr, C, fk);
              } else {
                // 双绝交错：正反两道弯月双绝弧交错斩！
                drawSlashArc(p, u.x - dir * 8 * sK, u.y, 26 * sK, 8.5 * sK, -1.5, 0.9, pr, C, fk);
                drawSlashArc(p, u.x + dir * 8 * sK, u.y, 26 * sK, 8.5 * sK, 1.6, 4.0, ease.outExpo(clamp((age - 0.03) / 0.08)), C, fk);
              }
              if (age < 0.13) flare(p, u.x, u.y, 22 * sK * (1 - age / 0.13), 1 - age / 0.13, C);
            }
            ps.draw(p, 'front');
          },
        };
      },
    });
  });

  // =========================================================================
  // 6. 妖兽·扑咬（血盆弧形巨口 + 上下两排锐利三角形白骨獠牙轰然合咬喷血！）
  // =========================================================================
  FX.register({
    id: 'monster.bite',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·扑咬',
    subtitle: '怪物外功 · 血盆弧口尖锐獠牙合咬',
    element: 'none',
    elementLabel: '妖兽扑咬',
    targetMode: 'single',
    glyph: '咬',
    accent: '#ef4444',
    tags: ['血盆弧形上下颌', '实体白骨三角獠牙', '合咬猩红血雾'],
    desc: '妖兽猛扑张开血盆大口，上下两排锋利锯齿白骨獠牙轰然咬合撕裂我方主目标！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#2e050a', '#991b1b', '#ef4444', '#fca5a5', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
      var t = 0, sent = false;
      function drawJaw(p, cx, cy, sign, gap, alpha) {
        // sign = -1 上颌, +1 下颌
        var jawW = 24 * sK;
        var prev = null;
        for (var i = -3; i <= 3; i++) {
          var q = i / 3;
          var gx = cx + q * jawW;
          var gy = cy + sign * (gap + (1 - q * q) * 8 * sK);
          if (prev) p.beam(prev[0], prev[1], gx, gy, 3.2 * sK, C[2], alpha);
          prev = [gx, gy];
          // 锯齿尖锐三角形白骨獠牙（犬齿最长！）
          if (i >= -2 && i <= 2) {
            var toothH = (Math.abs(i) === 1 ? 15 : i === 0 ? 10 : 11) * sK;
            var toothW = (Math.abs(i) === 1 ? 4.2 : 3.2) * sK;
            p.poly([[gx - toothW, gy], [gx + toothW, gy], [gx, gy - sign * toothH]], Math.abs(i) === 1 ? WHITE : C[3], alpha);
            p.line(gx - toothW * 0.5, gy, gx, gy - sign * toothH, WHITE, alpha);
          }
        }
      }
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.12) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.03, shake: 0.2, amp: 4.8, targetIds: [u.id], skin: 'burn', damage: Math.round(240 + R.range(-15, 25)), badge: '妖兽扑咬' });
            for (var i = 0; i < 58; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 310) * sK;
              ps.spawn(P.SPARK, u.x + R.range(-8, 8), u.y + R.range(-6, 6), Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          if (t < 0.42) {
            var q = clamp(t / 0.12), fk = t > 0.18 ? 1 - (t - 0.18) / 0.24 : 1;
            var gap = (22 - 19 * ease.inQuad(q)) * sK;
            drawJaw(p, u.x, u.y, -1, gap, fk);
            drawJaw(p, u.x, u.y, 1, gap, fk);
            if (t >= 0.12 && t < 0.28) flare(p, u.x, u.y, 32 * sK * (1 - (t - 0.12) / 0.16), 1 - (t - 0.12) / 0.16, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 7. 妖兽·赤乌焚息（宽扇形滚滚烈焰龙息洪流横扫我方全阵 + 全阵真火舌！）
  // =========================================================================
  FX.register({
    id: 'monster.flame-breath',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·赤乌焚息',
    subtitle: '怪物术法 · 宽扇形滚滚龙息焚全阵',
    element: 'fire',
    elementLabel: '赤乌焚息',
    targetMode: 'allEnemies',
    glyph: '息',
    accent: '#f97316',
    tags: ['宽扇形立体龙息洪流', '全阵翻滚烈焰火球', '全员脚下真火舌'],
    desc: '赤乌魔鸦振翅狂喷宽扇形灼热龙息火浪，炽白核心夹滚滚烈焰彻底淹没我方全体阵地！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget;
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (t < 0.36 && R.chance(210 * dt)) {
            var targetY = R.range(tb.headY - 8, tb.footY + 6);
            var dx = tb.cx - o.frontX, dy = targetY - o.y;
            ps.spawn(P.FIRE, o.frontX, o.y, dx * 4.2 + R.range(-35, 35), dy * 4.2 + R.range(-30, 30), R.range(0.18, 0.32), 0, R.range(4.2, 7.6) * sK, 0, PF.SMOKES);
          }
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, shake: 0.22, amp: 5.0, targetIds: allT.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(255 + R.range(-15, 25)), badge: '赤乌焚息' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.4, F[3], 0.82, 0.3);
            for (var i = 0; i < 72; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(85, 280) * sK;
              ps.spawn(P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.14) {
            var fk = 1 - smooth(0.32, 0.58, t);
            for (var i = 0; i < allT.length; i++) {
              var h = allT[i];
              scorchFloor(p, h.x, h.footY, 22 * sK, fk, fk, 4);
              drawFlame(p, h.x, h.footY + 2, 5.5 * sK, 24 * sK, F, t * 22 + i * 2, fk * 0.92, i + 1);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 宽扇形立体翻卷龙息洪流（有机起伏波浪边缘 + 三层外红/中橙/白热核，绝无生硬几何三角感！）
          if (t < 0.46) {
            var fk = 1 - smooth(0.26, 0.46, t), pr = ease.outQuad(clamp(t / 0.14));
            var tx = o.frontX + (tb.cx - o.frontX) * pr;
            var yTop = o.y + (tb.headY - 10 * sK - o.y) * pr;
            var yBot = o.y + (tb.footY + 8 * sK - o.y) * pr;
            var layers = [
              { spread: 1.0, col: F[2], a: 0.76, amp: 5.5 * sK, ph: 0 },
              { spread: 0.68, col: F[4], a: 0.82, amp: 4.0 * sK, ph: 2.1 },
              { spread: 0.34, col: F[6], a: 0.88, amp: 2.5 * sK, ph: 4.2 },
            ];
            for (var li = 0; li < layers.length; li++) {
              var ly = layers[li], topPts = [], botPts = [], segs = 10;
              var curTop = tb.cy + (yTop - tb.cy) * ly.spread;
              var curBot = tb.cy + (yBot - tb.cy) * ly.spread;
              for (var si = 0; si <= segs; si++) {
                var u = si / segs;
                var px = o.frontX + (tx - o.frontX) * u;
                var wave1 = Math.sin(u * 13 - t * 38 + ly.ph) * ly.amp * Math.sqrt(u);
                var wave2 = Math.cos(u * 11 - t * 34 + ly.ph + 1.4) * ly.amp * Math.sqrt(u);
                var pyT = (o.y - 2.5 * sK * ly.spread) + (curTop - (o.y - 2.5 * sK * ly.spread)) * u + wave1;
                var pyB = (o.y + 2.5 * sK * ly.spread) + (curBot - (o.y + 2.5 * sK * ly.spread)) * u + wave2;
                topPts.push([px, pyT]);
                botPts.unshift([px, pyB]);
              }
              // 前沿火焰喷涌锯齿舌尖
              var frontEdge = [];
              for (var fi = 1; fi < 6; fi++) {
                var fu = fi / 6;
                var fpy = curTop + (curBot - curTop) * fu;
                var jut = (Math.sin(fu * 16 - t * 44 + ly.ph) * 0.5 + 0.5) * 10 * sK * ly.spread * pr;
                frontEdge.push([tx + (tx >= o.frontX ? 1 : -1) * jut, fpy]);
              }
              p.poly(topPts.concat(frontEdge, botPts), ly.col, fk * ly.a);
            }
            p.disc(o.frontX, o.y, 7 * sK * fk, WHITE, fk);
            p.glow(o.frontX, o.y, 18 * sK, F[4], 0.45 * fk);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 8. 妖兽·巨猿震击（三道弯月血爪弧痕斜撕 + 震飞岩砾）
  // =========================================================================
  FX.register({
    id: 'monster.claw',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·巨猿震击',
    subtitle: '怪物外功 · 三道弯弧血爪撕裂',
    element: 'none',
    elementLabel: '巨猿重爪',
    targetMode: 'single',
    glyph: '爪',
    accent: '#fb923c',
    tags: ['三道弯月血爪弧痕', '血金火花崩飞', '敌方重击'],
    desc: '魔化巨猿怒挥三道弯曲尖锐的猩红金边巨爪弧痕狠狠斜撕我方主目标，震起碎砾与火星！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#2e0806', '#b91c1c', '#f97316', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.032, shake: 0.22, amp: 5.2, targetIds: [u.id], skin: 'burn', damage: Math.round(300 + R.range(-18, 30)), crit: true, badge: '巨猿重爪' });
            for (var i = 0; i < 60; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 340) * sK;
              ps.spawn(i % 3 === 0 ? P.GRIT : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.14, 0.34), R.pick([WHITE, C[3], C[2]]), 2.0);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          if (t >= 0.04 && t < 0.4) {
            var age = t - 0.04, fk = 1 - smooth(0.16, 0.36, age), pr = ease.outExpo(clamp(age / 0.07));
            for (var c = -1; c <= 1; c++) {
              drawCurvedClaw(p, u.x + c * 9 * sK, u.y + c * 5 * sK, (56 - Math.abs(c) * 8) * sK, 10 * sK, 2.32, (7.5 - Math.abs(c) * 1.4) * sK, pr, C, fk);
            }
            if (age < 0.14) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 9. 特质·蓄意爆发（坍缩吸光 → 八芒白金真伤裂星核爆 + 全阵次要目标冲击十字波）
  // =========================================================================
  FX.register({
    id: 'trait.xuyi',
    category: 'feedback',
    name: '特质·蓄意爆发',
    subtitle: '灵阶特质 · 坍缩八芒裂星真伤+全阵溅射',
    element: 'none',
    elementLabel: '蓄意真伤',
    targetMode: 'allEnemies',
    glyph: '蓄',
    accent: '#fef08a',
    tags: ['瞬时坍缩吸光', '八芒炽白真伤裂星', '全阵物理溅射波'],
    desc: '积伤满溢反击：瞬间吸光坍缩后于主目标轰然炸开炽白鎏金八芒真伤裂星，赤金物理震波溅射扫碎敌方全阵！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#2e1604', '#b45309', '#f59e0b', '#fef08a', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.1;
      var maxR = Math.max(48 * sK, Math.hypot(tb.halfW, tb.halfH) + 26 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, G[3], G[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.1) {
            hit1 = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.04, shake: 0.28, amp: 6.4, targetIds: [primary.id], skin: 'crit', damage: Math.round(680 + R.range(-30, 55)), crit: true, badge: '蓄意·真伤裂星' });
            lights.add(primary.x, primary.y, 92 * sK, WHITE, 0.96, 0.28);
            for (var i = 0; i < 88; i++) {
              var h = i < 52 ? primary : allT[i % allT.length], a = R.range(0, TAU), sp = R.range(130, 440) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.16, 0.38), R.pick([WHITE, G[3], G[2]]), R.range(1.0, 2.4));
            }
          }
          if (!hit2 && secs.length && t >= 0.18) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'gold', damage: Math.round(320 + R.range(-18, 30)), badge: '蓄意物理溅射' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.12) unlight(p, primary.x, primary.y, 38 * sK * (t / 0.12), 0.72);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.11s 向心坍缩蓄势
          if (t < 0.12) {
            var q = 1 - t / 0.12;
            p.ring(primary.x, primary.y, (6 + 34 * q) * sK, 2.8, G[3], 1);
          }
          if (t >= 0.1) {
            var age = t - 0.1, u = clamp(age / 0.44), fk = 1 - u;
            // 八芒实体白金裂星爆刃！
            for (var b = 0; b < 8; b++) {
              var a = (b * TAU) / 8 + 0.2, len = (b % 2 === 0 ? 46 : 28) * sK * ease.outExpo(clamp(age / 0.12));
              var ex = primary.x + Math.cos(a) * len, ey = primary.y + Math.sin(a) * len;
              var nx = -Math.sin(a) * (b % 2 === 0 ? 4.5 : 2.5) * sK * fk, ny = Math.cos(a) * (b % 2 === 0 ? 4.5 : 2.5) * sK * fk;
              p.poly([[primary.x + nx, primary.y + ny], [ex, ey], [primary.x - nx, primary.y - ny]], b % 2 === 0 ? WHITE : G[3], fk);
            }
            p.ring(primary.x, primary.y, (8 + maxR * ease.outCubic(u)) * sK, 5.2 * fk, u < 0.25 ? WHITE : G[3], fk);
            // 次要目标独立赤金冲击十字与震环
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              if (age > 0.06 && age < 0.36) {
                var sf = 1 - (age - 0.06) / 0.3;
                p.ring(s.x, s.y, (5 + 24 * (1 - sf)) * sK, 2.6 * sf, G[2], sf);
                sparkle(p, s.x, s.y, 12 * sK * sf, WHITE, G[2], sf);
              }
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 10. 特质·燃烧跳伤（轻快干脆无震屏 · 胸口两簇摇曳噬魂真火舌）
  // =========================================================================
  FX.register({
    id: 'trait.ranhun',
    category: 'feedback',
    name: '特质·燃烧跳伤',
    subtitle: '持续火伤 DoT · 轻快双簇真火舌',
    element: 'fire',
    elementLabel: '燃烧DoT',
    targetMode: 'single',
    glyph: '烧',
    accent: '#fb923c',
    tags: ['轻快跳伤无震屏', '双簇噬魂真火舌', '上飘红金余烬'],
    desc: '每秒持续燃烧 DoT：无暗幕不震屏，目标胸口轻快窜起两簇橙红真火舌与余烬！',
    duration: 0.44,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 7), R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.86 : 1.05;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, F[5], F[3], F[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.44,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.04) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'burn', damage: Math.round(145 + R.range(-10, 18)), badge: '燃烧' });
            for (var i = 0; i < 32; i++) {
              ps.spawn(i % 2 ? P.EMBER : P.SPARK, u.x + R.range(-10, 10), u.y + R.range(-8, 10), R.range(-48, 48), -R.range(48, 135) * sK, R.range(0.16, 0.34), F[3], 1.5);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          var fk = 1 - smooth(0.24, 0.44, t);
          drawFlame(p, u.x - 4 * sK, u.y + 8 * sK, 5.2 * sK, 20 * sK, F, t * 24, fk, 1);
          drawFlame(p, u.x + 5 * sK, u.y + 10 * sK, 4.2 * sK, 16 * sK, F, t * 26 + 2, fk * 0.9, 2);
          p.glow(u.x, u.y, 20 * sK, F[3], 0.28 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 11. 追忆装备·恶雷（伥虎镇魂佩：暴击触发木属性青黑恶雷劈落！）
  // =========================================================================
  FX.register({
    id: 'equip.elei',
    category: 'feedback',
    name: '装备·恶雷(镇魂佩)',
    subtitle: '追忆装备触发 · 暴击降青黑恶雷',
    element: 'wood',
    elementLabel: '恶雷被动',
    targetMode: 'single',
    glyph: '恶',
    accent: '#4ade80',
    tags: ['伥虎镇魂佩触发', '青黑锯齿狂雷', '100%AD+50%AP木伤'],
    desc: '伥虎镇魂佩【恶雷】：暴击时引动青黑煞雷自穹顶直劈主目标（5s 冷却，100% 物攻 + 50% 术攻木系术法伤害）！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#051910', '#14532d', '#22c55e', '#bef264', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var topY = Math.max(6, u.headY - 68 * sK);
      var b1 = zigzag(R, u.x, topY, u.x, u.footY, 0.22, 0.38);
      var b2 = zigzag(R, u.x - 10 * sK, topY + 12, u.x + 12 * sK, u.footY - 2, 0.34, 0.46);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.06) {
            sent = true;
            env.hit({ stop: 0.028, shake: 0.18, amp: 4.5, targetIds: [u.id], skin: 'lightning', damage: Math.round(310 + R.range(-18, 30)), crit: true, badge: '镇魂佩·恶雷' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 320) * sK;
              ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.32));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.06) scorchFloor(p, u.x, u.footY, 28 * sK, 1 - clamp((t - 0.06) / 0.44), 1 - clamp((t - 0.06) / 0.44), 5);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.05 && t < 0.46) {
            var age = t - 0.05, fk = 1 - age / 0.41;
            strokeBolt(p, b1, 3.8 * fk * sK, C, fk);
            strokeBolt(p, b2, 2.2 * fk * sK, C, fk * 0.85);
            band(p, u.x, u.footY, (10 + 30 * ease.outCubic(age / 0.41)) * sK, 0.22, 4.0 * fk, fk, C, null, age < 0.06);
            if (age < 0.14) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 12. 追忆装备·星陨（星陨镇灵冠：开战 10s 天降全敌阵烈焰巨陨星 + 燃烧！）
  // =========================================================================
  FX.register({
    id: 'equip.xingyun',
    category: 'feedback',
    name: '装备·星陨(镇灵冠)',
    subtitle: '追忆装备触发 · 10秒天降全阵火陨星',
    element: 'fire',
    elementLabel: '星陨被动',
    targetMode: 'allEnemies',
    glyph: '陨',
    accent: '#f97316',
    tags: ['星陨镇灵冠触发', '实体灼热陨石天降', '全敌火物伤+燃烧'],
    desc: '星陨镇灵冠【星陨】：开战 10 秒瞬间引落灼热燃烧巨陨石轰砸敌方全体（200% AD + 100% AP 火物理并施加燃烧）！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var sx = tb.cx - 56 * sK, sy = Math.max(4, tb.headY - 62 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.16) {
            hit1 = true;
            env.hit({ stop: 0.038, shake: 0.26, amp: 6.0, targetIds: [primary.id], skin: 'burn', damage: Math.round(520 + R.range(-25, 45)), crit: true, badge: '镇灵冠·星陨' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.5, F[3], 0.92, 0.32);
            for (var i = 0; i < 88; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(100, 360) * sK;
              ps.spawn(i % 3 === 0 ? P.FIRE : P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 70, R.range(0.18, 0.4), 0, R.range(3, 6) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(350 + R.range(-18, 30)), badge: '星陨焚身' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.16) {
            var fk = 1 - smooth(0.32, 0.58, t);
            scorchFloor(p, tb.cx, tb.footY, Math.max(38, tb.halfW + 16) * sK, fk, fk, 6);
            for (var i = 0; i < allT.length; i++) drawFlame(p, allT[i].x, allT[i].footY + 2, 5.5 * sK, 22 * sK, F, t * 22 + i, fk, i + 1);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.18s：巨大刻面炽焰陨星斜掠砸向全阵中心！
          if (t < 0.2) {
            var q = ease.inQuad(clamp(t / 0.16)), af = t > 0.16 ? 1 - (t - 0.16) / 0.04 : 1;
            var mx = sx + (tb.cx - sx) * q, my = sy + (tb.cy - sy) * q;
            p.beam(sx, sy, mx, my, 14 * sK * af, function (uu, vv) { return vv < 0.4 ? WHITE : vv < 0.72 ? F[5] : F[2]; }, af * 0.9);
            // 实体不规则灼热陨石块
            var r = 13 * sK;
            p.poly([[mx - r, my], [mx - r * 0.5, my - r * 0.9], [mx + r * 0.6, my - r * 0.7], [mx + r, my + r * 0.2], [mx + r * 0.3, my + r * 0.95], [mx - r * 0.6, my + r * 0.75]], F[1], af);
            p.circle(mx + 2, my + 2, r * 0.62, F[4], af);
            p.disc(mx + 3, my + 3, r * 0.32, WHITE, af);
          }
          if (t >= 0.16) {
            var age = t - 0.16, u = clamp(age / 0.42), fk = 1 - u;
            var maxR = Math.max(46 * sK, Math.hypot(tb.halfW, tb.halfH) + 22 * sK);
            p.ring(tb.cx, tb.cy, (10 + maxR * ease.outCubic(u)) * sK, 5.2 * fk, u < 0.25 ? WHITE : F[4], fk);
            if (age < 0.18) flare(p, tb.cx, tb.cy, 44 * sK * (1 - age / 0.18), 1 - age / 0.18, F);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 13. 通用暴击爆裂反馈（八芒白金极光十字星刃 + 双重冲击波环 + 顿帧震屏）
  // =========================================================================
  FX.register({
    id: 'feedback.crit',
    category: 'feedback',
    name: '反馈·通用暴击爆裂',
    subtitle: '通用打击反馈 · 八芒白金极光刃星',
    element: 'metal',
    elementLabel: '暴击反馈',
    targetMode: 'single',
    glyph: '暴',
    accent: '#ffef9f',
    tags: ['立体八芒白金刃星', '双重极速震环', '顿帧震屏跳大字'],
    desc: '通用暴击爆裂反馈：骤绽立体八芒白金极光刃星 + 双重冲击波环 + 顿帧震屏与大字！',
    duration: 0.48,
    create: function (env) {
      var G = fit(FX.PAL.gold, 7), R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[5], G[4]] });
      var t = 0, sent = false;
      return {
        duration: 0.48,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.03) {
            sent = true;
            env.hit({ stop: 0.038, shake: 0.24, amp: 5.8, targetIds: [u.id], skin: 'crit', damage: 888, crit: true, badge: '致命暴击' });
            for (var i = 0; i < 72; i++) {
              var a = R.range(0, TAU), sp = R.range(120, 430) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34), R.pick([WHITE, G[5], G[4]]), R.range(1.0, 2.3));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          var u2 = clamp(t / 0.42), fk = 1 - u2;
          // 立体八芒白金刃星
          for (var b = 0; b < 8; b++) {
            var a = (b * TAU) / 8, len = (b % 2 === 0 ? 44 : 24) * sK * ease.outExpo(clamp(t / 0.1));
            var nx = -Math.sin(a) * (b % 2 === 0 ? 4.2 : 2.2) * sK * fk, ny = Math.cos(a) * (b % 2 === 0 ? 4.2 : 2.2) * sK * fk;
            p.poly([[u.x + nx, u.y + ny], [u.x + Math.cos(a) * len, u.y + Math.sin(a) * len], [u.x - nx, u.y - ny]], b % 2 === 0 ? WHITE : G[4], fk);
          }
          p.ring(u.x, u.y, (8 + 46 * ease.outCubic(u2)) * sK, 4.4 * fk, u2 < 0.25 ? WHITE : G[4], fk);
          p.ring(u.x, u.y, (5 + 28 * ease.outCubic(u2)) * sK, 2.6 * fk, G[5], fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 14. 败退魂散 & 金碧重生光柱（前段碎魂上升幽灵微团 → 后段金碧圣莲重聚复苏！）
  // =========================================================================
  FX.register({
    id: 'feedback.defeat',
    category: 'feedback',
    name: '反馈·败退魂散&重生',
    subtitle: '生死演出 · 幽魂碎散与金莲重聚',
    element: 'none',
    elementLabel: '生死反馈',
    targetMode: 'single',
    glyph: '生',
    accent: '#94a3b8',
    tags: ['灰白幽魂碎升', '金碧重生大仙莲', '贯天复苏圣柱'],
    desc: '演示单位败退魂散（灰白幽魂碎片缓缓升空消散）及随后的金碧九瓣圣莲重聚复苏演出！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#0f172a', '#475569', '#cbd5e1', '#4ade80', '#fde047', '#ffffff'], 6);
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[2], C[3], C[4]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.05) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'void', badge: '败退魂散 → 复苏', defeatDemo: true });
            for (var i = 0; i < 68; i++) {
              ps.spawn(i % 2 ? P.SMOKE : P.STAR, u.x + R.range(-16, 16) * sK, u.y + R.range(-20, 20), R.range(-38, 38), -R.range(48, 160) * sK, R.range(0.24, 0.46), i % 3 === 0 ? C[3] : C[2], R.range(1.2, 4.2) * sK);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t > 0.24) {
            var rk = 1 - smooth(0.42, 0.58, t);
            drawPixelLotus(p, u.x, u.footY - 2, 26 * sK, 9.5 * sK, 8, t * 2.5, H, rk, ease.outBack(clamp((t - 0.24) / 0.14)));
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.30s：3 团灰白飘升的像素魂魄光焰
          if (t < 0.34) {
            var sk = 1 - smooth(0.18, 0.34, t);
            for (var g = -1; g <= 1; g++) {
              var gx = u.x + g * 12 * sK + Math.sin(t * 14 + g) * 4;
              var gy = u.y - t * 95 * sK + Math.abs(g) * 6 * sK;
              p.circle(gx, gy, 4.5 * sK * sk, C[2], sk * 0.85);
              p.disc(gx, gy - 1, 2.2 * sK * sk, WHITE, sk);
              p.line(gx, gy + 3 * sK, gx - g * 3, gy + 12 * sK, C[1], sk * 0.7);
            }
          }
          // 0.24~0.58s：金碧重生圣柱与华光复苏！
          if (t > 0.24) {
            var age = t - 0.24, rk = 1 - age / 0.34;
            p.beam(u.x, u.footY, u.x, u.footY - 68 * sK * ease.outCubic(Math.min(1, age * 5)), 9 * rk * sK, function (uu, vv) { return vv < 0.45 ? WHITE : (vv < 0.75 ? C[4] : C[3]); }, rk * 0.9);
            if (age < 0.14) flare(p, u.x, u.y, 32 * sK * (1 - age / 0.14), 1 - age / 0.14, H);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 15. 正式通用普攻分发器（feedback.attack：五式连段 + 闪避掠风态，供正式战斗直接调用）
  // =========================================================================
  var ATTACK_VARIANT_MAP = {
    'slash-down': 'basic.slash-1',
    'slash-up': 'basic.slash-2',
    thrust: 'basic.thrust-3',
    sweep: 'basic.sweep-4',
    cross: 'basic.cross-5',
  };
  var ATTACK_VARIANT_LIST = ['basic.slash-1', 'basic.slash-2', 'basic.thrust-3', 'basic.sweep-4', 'basic.cross-5'];

  FX.register({
    id: 'feedback.attack',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·通用五式普攻',
    subtitle: '正式战斗通用普攻 · 五式弯月剑弧与疾刺',
    element: 'none',
    elementLabel: '通用普攻',
    targetMode: 'single',
    glyph: '攻',
    accent: '#fde047',
    duration: 0.46,
    create: function (env) {
      var ex = env.extra || {};
      // 闪避（hit === false）：轻盈掠风青白气刃，无血光震颤
      if (ex.hit === false) {
        var W = fit(['#1e293b', '#64748b', '#cbd5e1', '#ffffff'], 4);
        var u = env.primaryTarget || env.origin, dir = env.dir || 1, sK = env.isPortrait ? 0.86 : 1.04;
        var t = 0;
        return {
          duration: 0.34,
          countParticles: function () { return 6; },
          update: function (dt) { t += dt; },
          draw: function (p) {
            var fk = 1 - smooth(0.14, 0.34, t), pr = ease.outCubic(clamp(t / 0.12));
            drawSlashArc(p, u.x - dir * 10 * sK, u.y, 26 * sK, 3.6 * sK, -1.1, 0.9, pr, W, fk * 0.55);
          },
        };
      }
      var v = ex.attackVariant;
      var subId = typeof v === 'string' && ATTACK_VARIANT_MAP[v]
        ? ATTACK_VARIANT_MAP[v]
        : ATTACK_VARIANT_LIST[(typeof v === 'number' ? Math.abs(v | 0) : (env.seed | 0)) % 5];
      var subDef = FX.byId[subId];
      if (subDef && typeof subDef.create === 'function') {
        return subDef.create(env);
      }
      return { duration: 0.36, update: function () {}, draw: function () {} };
    },
  });

  // =========================================================================
  // 16. 破招 / 拆招 / 受击短促激荡反馈（feedback.impact）
  // =========================================================================
  FX.register({
    id: 'feedback.impact',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·破招拆招激荡',
    subtitle: '通用打击反馈 · 破招猩红裂星 / 拆招青玉盾弹',
    element: 'none',
    elementLabel: '受击反馈',
    targetMode: 'single',
    glyph: '震',
    accent: '#f97316',
    duration: 0.38,
    create: function (env) {
      var ex = env.extra || {};
      var isBroken = !!ex.broken, isParried = !!ex.parried && !isBroken;
      var pal = isBroken
        ? fit(['#450a0a', '#dc2626', '#fb923c', '#fef08a', '#ffffff'], 5)
        : isParried
          ? fit(['#064e3b', '#0d9488', '#5eead4', '#ccfbf1', '#ffffff'], 5)
          : fit(['#1e293b', '#f59e0b', '#fde047', '#ffffff'], 4);
      var R = new Rng(env.seed), u = env.primaryTarget || env.origin, sK = env.isPortrait ? 0.85 : 1.05;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, pal[pal.length - 2], pal[pal.length - 3]] });
      var t = 0, burst = false;
      return {
        duration: 0.38,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!burst && t >= 0.01) {
            burst = true;
            var cnt = isBroken ? 44 : 28;
            for (var i = 0; i < cnt; i++) {
              var a = R.range(0, TAU), sp = R.range(90, isBroken ? 320 : 220) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 25, R.range(0.12, 0.28), R.pick([WHITE, pal[pal.length - 2], pal[1]]), R.range(0.9, 1.8));
            }
          }
          ps.update(dt);
        },
        draw: function (p) {
          var q = clamp(t / 0.36), fk = 1 - q;
          if (isParried) {
            // 青玉六角御盾弹反光环
            var r = (12 + 20 * ease.outCubic(q)) * sK;
            var pts = [];
            for (var i = 0; i < 6; i++) {
              var a = (i * TAU) / 6 + t * 2.2;
              pts.push([u.x + Math.cos(a) * r, u.y + Math.sin(a) * r]);
            }
            for (var j = 0; j < 6; j++) p.line(pts[j][0], pts[j][1], pts[(j + 1) % 6][0], pts[(j + 1) % 6][1], j % 2 ? WHITE : pal[2], fk);
            p.ring(u.x, u.y, r * 0.82, 2.6 * fk, pal[2], fk * 0.85);
          } else if (isBroken) {
            // 猩红破招碎裂星爆
            for (var k = 0; k < 6; k++) {
              var ba = (k * TAU) / 6 + 0.35;
              var bl = (16 + 24 * ease.outExpo(clamp(t / 0.1))) * sK;
              p.beam(u.x, u.y, u.x + Math.cos(ba) * bl, u.y + Math.sin(ba) * bl, 3.2 * fk * sK, k % 2 ? WHITE : pal[2], fk);
            }
            p.ring(u.x, u.y, (10 + 34 * ease.outCubic(q)) * sK, 3.6 * fk, pal[2], fk);
          } else {
            p.ring(u.x, u.y, (8 + 24 * ease.outCubic(q)) * sK, 2.8 * fk, pal[2], fk);
          }
          p.glow(u.x, u.y, 26 * sK, pal[pal.length - 2], 0.42 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 17. 地面五行聚灵蓄力吟唱法阵（feedback.castRing · 常驻持久态 + pulse 释放收束）
  // =========================================================================
  var ELEMENT_RING_PALS = {
    metal: ['#451a03', '#d97706', '#facc15', '#fef08a', '#ffffff'],
    wood: ['#052e16', '#16a34a', '#4ade80', '#bbf7d0', '#ffffff'],
    water: ['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'],
    fire: ['#450a0a', '#ea580c', '#fb923c', '#fed7aa', '#ffffff'],
    earth: ['#451a03', '#a16207', '#eab308', '#fef08a', '#ffffff'],
    none: ['#1e1b4b', '#6366f1', '#a5b4fc', '#e0e7ff', '#ffffff'],
  };

  FX.register({
    id: 'feedback.castRing',
    category: 'feedback',
    hiddenInGallery: true,
    isPersistentOnly: true,
    name: '反馈·五行吟唱聚灵阵',
    subtitle: '蓄力读条地面法阵 · 随五行切色旋转汇聚灵点',
    element: 'none',
    elementLabel: '吟唱蓄力',
    targetMode: 'self',
    glyph: '吟',
    accent: '#a5b4fc',
    duration: 0.5,
    create: function (env) {
      var inst = FX.byId['feedback.castRing'].createPersistent(env);
      var anc = env.primaryTarget || env.origin;
      var t = 0;
      return {
        duration: 0.5,
        update: function (dt) { t += dt; if (inst.update) inst.update(dt); },
        drawBack: function (p) { inst.drawBack(p, t, anc); },
        draw: function (p) { inst.draw(p, t, anc); },
      };
    },
    createPersistent: function (env) {
      var ex = env.extra || {};
      var elKey = ex.element && ELEMENT_RING_PALS[ex.element] ? ex.element : 'none';
      var C = fit(ELEMENT_RING_PALS[elKey], 5);
      var R = new Rng(env.seed);
      var castSec = Math.max(0.25, ((ex.castMs || 1200) / 1000));
      var pulseEnergy = 0;
      var sparks = [];
      for (var i = 0; i < 10; i++) {
        sparks.push({ ang: (i / 10) * TAU, rFrac: R.range(0.55, 1.05), ph: R.range(0, TAU), spd: R.range(1.6, 2.8) });
      }
      return {
        pulse: function () { pulseEnergy = 1; },
        countParticles: function () { return sparks.length; },
        update: function (dt) {
          if (pulseEnergy > 0) pulseEnergy = Math.max(0, pulseEnergy - dt * 4.5);
        },
        drawBack: function (p, t, anc) {
          var prog = clamp(t / castSec);
          var rx = Math.max(18, (anc.w || 32) * 0.72) * (0.86 + 0.14 * prog + pulseEnergy * 0.25);
          var ry = rx * 0.34;
          var fy = anc.footY - 2;
          var a = 0.65 + 0.25 * prog;
          // 地面旋转八卦灵纹阵环
          FX.drawBaguaArray(p, anc.x, fy, rx, ry, t * (2.2 + prog * 1.8), C[2], pulseEnergy > 0.2 ? WHITE : C[3], a, 6);
          band(p, anc.x, fy, rx * (1 - 0.14 * Math.sin(t * 6)), 0.34, 1.8 + pulseEnergy * 1.6, a, [C[1], C[2], C[3], WHITE], null, pulseEnergy > 0.35);
          p.glow(anc.x, fy, rx * 1.1, C[2], 0.28 + pulseEnergy * 0.45);
        },
        draw: function (p, t, anc) {
          var prog = clamp(t / castSec);
          var rx = Math.max(16, (anc.w || 32) * 0.66);
          for (var i = 0; i < sparks.length; i++) {
            var sp = sparks[i];
            var u = (t * sp.spd + sp.ph) % 1;
            var ang = sp.ang + t * 2.6;
            var curR = rx * sp.rFrac * (1 - u * 0.55);
            var px = anc.x + Math.cos(ang) * curR;
            var py = anc.footY - 3 - u * ((anc.h || 46) * 0.78);
            p.dot(px, py, u > 0.65 ? WHITE : C[3], (1 - u * 0.6) * (0.65 + 0.35 * prog));
          }
          if (pulseEnergy > 0.08) {
            p.ring(anc.x, anc.y, (10 + 22 * (1 - pulseEnergy)), 2.5 * pulseEnergy, WHITE, pulseEnergy);
          }
        },
      };
    },
  });

  // =========================================================================
  // 18. 战内倒地复活金莲圣柱（feedback.revive）
  // =========================================================================
  FX.register({
    id: 'feedback.revive',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·金莲复苏',
    subtitle: '战内复活 · 八瓣金碧仙莲与冲天复苏圣柱',
    element: 'wood',
    elementLabel: '复苏重生',
    targetMode: 'singleAlly',
    glyph: '复',
    accent: '#4ade80',
    duration: 0.56,
    create: function (env) {
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget || env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, H[3], H[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.02) {
            sent = true;
            for (var i = 0; i < 56; i++) {
              ps.spawn(P.STAR, u.x + R.range(-18, 18) * sK, u.footY - R.range(0, 12), R.range(-24, 24), -R.range(70, 195) * sK, R.range(0.24, 0.48), R.pick([WHITE, H[3], H[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.56, t);
          drawPixelLotus(p, u.x, u.footY - 2, 26 * sK, 9.5 * sK, 8, t * 2.4, H, fk, ease.outBack(clamp(t / 0.16)));
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.28, 0.56, t), hCur = 72 * sK * ease.outCubic(clamp(t / 0.18));
          p.beam(u.x, u.footY, u.x, u.footY - hCur, 10 * fk * sK, function (uu, vv) { return vv < 0.42 ? WHITE : vv < 0.72 ? H[3] : H[2]; }, fk * 0.92);
          if (t < 0.2) flare(p, u.x, u.y, 34 * sK * (1 - t / 0.2), 1 - t / 0.2, H);
          p.glow(u.x, u.y, 34 * sK, H[2], 0.48 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 19. 持续回春/回灵微光（feedback.regen）与未知技能兜底爆发（feedback.burst）
  // =========================================================================
  FX.register({
    id: 'feedback.regen',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·回春灵光',
    subtitle: '持续回血/回灵 · 碧翠像素星芒轻升',
    element: 'wood',
    elementLabel: '回春反馈',
    targetMode: 'self',
    glyph: '润',
    accent: '#4ade80',
    duration: 0.46,
    create: function (env) {
      var H = fit(['#052e16', '#22c55e', '#86efac', '#ffffff'], 4);
      var R = new Rng(env.seed), u = env.primaryTarget || env.origin, sK = env.isPortrait ? 0.86 : 1.04;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, H[2], H[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.46,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent) {
            sent = true;
            for (var i = 0; i < 28; i++) {
              ps.spawn(P.STAR, u.x + R.range(-15, 15) * sK, u.footY - R.range(2, 26), R.range(-16, 16), -R.range(45, 115) * sK, R.range(0.2, 0.42), R.pick([WHITE, H[2], H[1]]), R.range(0.8, 1.7));
            }
          }
          ps.update(dt);
        },
        draw: function (p) {
          var fk = 1 - smooth(0.22, 0.46, t);
          band(p, u.x, u.footY - 2, (12 + 12 * clamp(t / 0.38)) * sK, 0.28, 2.2 * fk, fk * 0.8, H);
          p.glow(u.x, u.y, 22 * sK, H[2], 0.34 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  FX.register({
    id: 'feedback.burst',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·通用灵气爆发',
    subtitle: '通用兜底 · 五星灵光激流直击',
    element: 'none',
    elementLabel: '通用爆发',
    targetMode: 'single',
    glyph: '爆',
    accent: '#c084fc',
    duration: 0.5,
    create: function (env) {
      var ex = env.extra || {};
      var elKey = ex.element && ELEMENT_RING_PALS[ex.element] ? ex.element : 'none';
      var C = fit(ELEMENT_RING_PALS[elKey], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget || o, sK = env.isPortrait ? 0.86 : 1.06;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, burst = false;
      return {
        duration: 0.5,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!burst && t >= 0.08) {
            burst = true;
            for (var i = 0; i < 46; i++) {
              var a = R.range(0, TAU), sp = R.range(90, 290) * sK;
              ps.spawn(i % 2 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 30, R.range(0.16, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 1.9));
            }
          }
          ps.update(dt);
        },
        draw: function (p) {
          if (t < 0.2) {
            var q = ease.outQuad(clamp(t / 0.1)), af = 1 - smooth(0.1, 0.2, t);
            var px = o.frontX + (u.x - o.frontX) * q, py = o.y + (u.y - o.y) * q;
            p.beam(o.frontX, o.y, px, py, 5 * af * sK, function (uu, vv) { return vv < 0.4 ? WHITE : C[2]; }, af);
          }
          if (t >= 0.08) {
            var age = t - 0.08, fk = 1 - clamp(age / 0.42);
            p.ring(u.x, u.y, (8 + 32 * ease.outCubic(clamp(age / 0.35))) * sK, 3.6 * fk, age < 0.08 ? WHITE : C[3], fk);
            if (age < 0.16) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.16), 1 - age / 0.16, C);
            p.glow(u.x, u.y, 28 * sK, C[2], 0.44 * fk);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });
})(window);
