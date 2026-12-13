/**
 * 01 · 重斩 (ability.heavy-slash) · 金行重剑单体 · 0.56s 极速四重开山重劈（高密粒子版）
 *
 * 起点 origin -> 主目标 primaryTarget：
 * - 起点爆发赤金聚锋涡旋 + 双轨破风残影疾刺主目标；
 * - 主目标正中劈出四重叠加霸道开山剑弧（白热极光外刃 + 鎏金主弧 + 猩红暗焰边缘 + 内层回波），
 *   顺切线狂飙 85+ 弹跳灼金火星、32 枚金芒剑气残屑、碎石与贴地尘暴烟云，脚下撕开璀璨金色地裂！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, PF = FX.PF, Rng = FX.Rng;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band, floorCrack = FX.floorCrack;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  function onArc(s, r, a) {
    var lx = Math.cos(a) * r, ly = Math.sin(a) * r * s.sy;
    var c = Math.cos(s.rot), n = Math.sin(s.rot);
    return [s.cx + lx * c - ly * n, s.cy + lx * n + ly * c];
  }

  function drawCrescent(p, s, ta, L, W, age) {
    if (Math.abs(L) < 0.02 || W < 0.3) return;
    var R = s.ramp, n = R.length, dir = Math.sign(L) || 1, span = Math.abs(L);
    var c = Math.cos(s.rot), sn = Math.sin(s.rot), invSy = 1 / s.sy, B = s.R + 2;
    var rMax = s.R + 0.5, rMin = Math.max(0, s.R - W - 1);
    var rMax2 = rMax * rMax, rMin2 = rMin * rMin;
    p.shade(s.cx - B, s.cy - B, s.cx + B, s.cy + B, function (x, y, out) {
      var dx = x - s.cx, dy = y - s.cy;
      var lx = dx * c + dy * sn, ly = (-dx * sn + dy * c) * invSy;
      var r2 = lx * lx + ly * ly;
      if (r2 > rMax2 || r2 < rMin2) return;
      var u = (dir * (Math.atan2(ly, lx) - ta)) % TAU;
      if (u < 0) u += TAU;
      if (u > span) return;
      var v = u / span;
      var w = W * Math.pow(Math.sin(Math.PI * Math.pow(v, 1.9)), 0.52);
      if (w < 0.35) return;
      var r = Math.sqrt(r2);
      var q = (s.R - r) / w;
      if (q < 0 || q > 1) return;
      var ci = q < 0.28 && age < 0.58 ? 0 : Math.round(q * (n - 1) * 0.78 + age * 2.1 - v * 0.85 + 0.25);
      out.c = R[n - 1 - clamp(ci, 0, n - 1)];
      out.a = Math.min(1, v / 0.26);
    });
    for (var u2 = 0; u2 <= span; u2 += 0.28) {
      var pt = onArc(s, s.R - W * 0.35, ta + dir * u2);
      p.glow(pt[0], pt[1], 7 + W * 0.75, R[n - 3], 0.32 * (1 - age) * (u2 / span));
    }
  }

  function drawSlash(p, s, t) {
    var u = t - s.t0;
    if (u < 0) return;
    var span = s.a1 - s.a0;
    var head = ease.outExpo(clamp(u / s.sweep));
    var tail = smooth(s.sweep + s.hold, s.sweep + s.hold + s.trail, u);
    var age = clamp(u / (s.sweep + s.hold + s.trail));
    if (tail < 1) {
      drawCrescent(p, s, s.a0 + span * tail, span * (head - tail), s.W * (1 - tail * 0.45), age);
    }
    var th = 0.85 * (1 - clamp((u - s.sweep - s.hold) / (s.trail + 0.16)));
    if (tail > 0.02 && th > 0) {
      var step = 0.7 / (Math.abs(span) * s.R);
      for (var k = 0; k <= tail; k += step) {
        var pt = onArc(s, s.R - 0.4, s.a0 + span * k);
        p.dot(pt[0], pt[1], s.ramp[4] || s.ramp[s.ramp.length - 2], th * (0.45 + 0.55 * k));
      }
    }
  }

  FX.register({
    id: 'ability.heavy-slash',
    hotkey: '1',
    name: '重斩',
    subtitle: '金行重剑 · 开山巨斩',
    element: 'metal',
    elementLabel: '金行',
    targetMode: 'single',
    glyph: '斩',
    accent: '#f5c451',
    tags: ['四重开山弧', '百粒金火星', '金色地裂'],
    desc: '重剑聚锋突进至主目标身前，四重霸道赤金剑弧开山怒劈，爆出百粒弹跳火星与裂地尘暴。',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#280a08', '#7a190c', '#c93c10', '#f07c18', '#ffc438', '#ffe88a', '#fffbe0', '#ffffff'], 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var target = env.primaryTarget;
      var dir = env.dir;
      var sK = env.isPortrait ? 0.92 : 1.15;

      var sx = origin.frontX, sy = origin.y - 3 * sK;
      var tx = target.x, ty = target.y, footY = target.footY;
      var R0 = 40 * sK;
      var T_SLASH = 0.095;

      var cx = tx - dir * R0 * 0.56;
      var cy = ty - 3 * sK;
      var a0 = dir > 0 ? -2.42 : -0.72;
      var a1 = dir > 0 ? 1.12 : -4.26;

      // 三重高对比叠加开山剑弧：厚重猩红赤金主巨弧 + 内层高速回波 + 外弦白热极锋
      var rot = dir > 0 ? -0.25 : 0.25;
      var A = { cx: cx, cy: cy, R: R0 + 1.5 * sK, sy: 0.72, rot: rot, a0: a0, a1: a1, W: 16.5 * sK, t0: T_SLASH, sweep: 0.052, hold: 0.06, trail: 0.17, ramp: C };
      var E = { cx: cx - dir * 3, cy: cy + 2, R: R0 * 0.76, sy: 0.72, rot: rot, a0: a0 + (a1 - a0) * 0.06, a1: a1 - (a1 - a0) * 0.04, W: 7 * sK, t0: T_SLASH + 0.018, sweep: 0.052, hold: 0.038, trail: 0.15, ramp: C.slice(1) };
      var F = { cx: cx + dir * 2, cy: cy - 2, R: R0 * 1.15, sy: 0.65, rot: rot + dir * 0.1, a0: a0 + (a1 - a0) * 0.12, a1: a1 + dir * 0.18, W: 4.5 * sK, t0: T_SLASH + 0.008, sweep: 0.045, hold: 0.03, trail: 0.14, ramp: [C[3], C[5], C[6], WHITE] };

      var cracks = [
        floorCrack(R, -1, 36 * sK),
        floorCrack(R, 1, 38 * sK),
        floorCrack(R, dir, 48 * sK),
        floorCrack(R, -dir, 22 * sK),
      ];

      var ps = new Particles({
        rng: R,
        ground: function () { return footY; },
        sparks: ['#ffffff', '#fff5b8', '#ffd03a', '#ff5a14'],
      });
      var lights = new Lights();
      var tipPt = onArc(A, A.R - A.W * 0.25, A.a1);
      var t = 0, castSent = false, hitSent = false;
      var DUST = hex('#9c8669'), STONE = [hex('#d4bc96'), hex('#8a7254'), hex('#524234')];

      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'attack', casterId: origin.id });
          }
          if (t < T_SLASH) {
            for (var s0 = 0; s0 < 2; s0++) {
              if (!R.chance(0.85)) continue;
              var ang = R.range(0, TAU), D = R.range(16, 38) * sK;
              var px = sx + Math.cos(ang) * D, py = sy + Math.sin(ang) * D;
              var l = Math.hypot(sx - px, sy - py) || 1, v = l * 10;
              ps.spawn(P.STREAK, px, py, ((sx - px) / l) * v, ((sy - py) / l) * v, 0.085, R.pick([WHITE, C[6], C[4]]));
            }
          }
          if (!hitSent && t >= T_SLASH + 0.036) {
            hitSent = true;
            env.hit({
              stop: 0.038,
              shake: 0.2,
              amp: 5.6,
              targetIds: [target.id],
              skin: 'gold',
              damage: Math.round(450 + R.range(-25, 55)),
              crit: true,
              badge: '开山重斩',
            });
            lights.add(tx, ty, 76 * sK, C[4], 1.0, 0.3);
            lights.add(tx, ty, 36 * sK, WHITE, 1.0, 0.09);
            // 76 颗高初速弹跳灼金火星
            for (var i = 0; i < 76; i++) {
              var sa = (dir > 0 ? 0.25 : Math.PI - 0.25) + R.range(-1.55, 1.55);
              var sp = R.range(130, 460) * sK;
              ps.spawn(P.SPARK, tx + R.range(-6, 6), ty + R.range(-10, 8), Math.cos(sa) * sp, Math.sin(sa) * sp - 65, R.range(0.16, 0.4));
            }
            // 沿弯月弧甩出 32 枚高光剑气碎刃
            for (var j = 0; j < 32; j++) {
              var aa = A.a0 + (A.a1 - A.a0) * R.range(0.15, 1);
              var pt = onArc(A, A.R - R.range(0, 6), aa);
              var ox = pt[0] - A.cx, oy = pt[1] - A.cy, ol = Math.hypot(ox, oy) || 1;
              var msp = R.range(70, 210) * sK;
              ps.spawn(P.MOTE, pt[0], pt[1], (ox / ol) * msp, (oy / ol) * msp - 20, R.range(0.16, 0.34), R.pick([WHITE, C[6], C[5], C[4]]), R.range(0.7, 1.4));
            }
            // 14 颗闪烁金星 + 24 粒炸飞碎石 + 14 团滚地烟尘
            for (var st = 0; st < 14; st++) {
              ps.spawn(P.STAR, tx + R.range(-20, 20) * sK, ty + R.range(-22, 14) * sK, R.range(-30, 30), -R.range(10, 45), R.range(0.18, 0.36), R.pick([WHITE, C[6], C[5]]), R.range(1.0, 2.4));
            }
            for (var g = 0; g < 24; g++) {
              var ga = -Math.PI / 2 + R.range(-1.25, 1.25), gsp = R.range(90, 260) * sK;
              ps.spawn(P.GRIT, tx + R.range(-8, 8), footY - 1, Math.cos(ga) * gsp, Math.sin(ga) * gsp, R.range(0.22, 0.4), R.pick(STONE), R.chance(0.45) ? 2 : 1);
            }
            for (var d = 0; d < 14; d++) {
              var sd = R.sign();
              ps.spawn(P.SMOKE, tx + sd * R.range(2, 12), footY - 2, sd * R.range(60, 190) * sK, -R.range(8, 32), R.range(0.22, 0.38), DUST, R.range(2.8, 5.2) * sK, 0, PF.BIG);
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= T_SLASH + 0.032) {
            var cu = clamp((t - (T_SLASH + 0.032)) / 0.09);
            var fade = 1 - smooth(0.36, 0.55, t);
            for (var ci = 0; ci < cracks.length; ci++) {
              var cr = cracks[ci], m = Math.max(2, Math.ceil(cr.length * cu));
              for (var k = 1; k < m; k++) {
                p.line(tx + cr[k - 1][0], footY + cr[k - 1][1] + 1, tx + cr[k][0], footY + cr[k][1] + 1, C[0], fade);
                p.line(tx + cr[k - 1][0], footY + cr[k - 1][1], tx + cr[k][0], footY + cr[k][1], cu < 0.65 ? WHITE : C[5], fade);
                if (k % 2 === 0) p.glow(tx + cr[k][0], footY + cr[k][1], 7 * sK, C[4], 0.35 * fade);
              }
            }
            var ru = clamp((t - (T_SLASH + 0.032)) / 0.28);
            if (ru < 1) {
              band(p, tx, footY, (8 + 46 * sK) * ease.outCubic(ru), 0.22, Math.max(1.4, 6.5 * (1 - ru)), 1.1 - ru, [C[2], C[4], C[6], WHITE], function (g) { return Math.sin(g) < 0; }, ru < 0.26);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < T_SLASH + 0.08) {
            var ck = clamp(t / T_SLASH), cf = 1 - smooth(T_SLASH, T_SLASH + 0.08, t);
            sparkle(p, sx, sy, (3 + 8 * ck) * sK * cf, WHITE, C[5], 0.85 * cf);
            p.glow(sx, sy, 26 * sK, C[4], 0.55 * cf);
          }
          // 双轨破风突进残影线
          if (t >= T_SLASH - 0.04 && t < T_SLASH + 0.17) {
            var du = 1 - clamp((t - (T_SLASH - 0.04)) / 0.21);
            p.beam(sx, sy - 3, tx - dir * 6, ty - 3, 3.6 * du * sK, function (u, v) { return v < 0.48 ? WHITE : C[5]; }, du * 0.95);
            p.line(sx, sy + 5, tx - dir * 10, ty + 5, C[4], du * 0.75);
            p.glowLine(sx, sy, tx - dir * 6, ty, 12 * sK, C[4], 0.5 * du);
          }
          drawSlash(p, E, t);
          drawSlash(p, F, t);
          drawSlash(p, A, t);

          if (t >= T_SLASH + 0.032) {
            var ru = clamp((t - (T_SLASH + 0.032)) / 0.28);
            if (ru < 1) {
              band(p, tx, footY, (8 + 46 * sK) * ease.outCubic(ru), 0.22, Math.max(1.4, 6.5 * (1 - ru)), 1.1 - ru, [C[2], C[4], C[6], WHITE], function (g) { return Math.sin(g) >= 0; }, ru < 0.26);
            }
          }
          // 斩中主目标：交叉裂空斜刀痕 + 超亮八向星爆 + 刀尖星芒
          var imp = t - (T_SLASH + 0.032);
          if (imp >= 0 && imp < 0.22) {
            var ik = imp / 0.22;
            var slashLen = 34 * sK * ease.outExpo(clamp(imp / 0.04));
            p.beam(tx - dir * slashLen * 0.82, ty - slashLen * 0.68, tx + dir * slashLen * 0.82, ty + slashLen * 0.68, (5.5 * (1 - ik) + 0.8) * sK, function (u, v) { return v < 0.5 ? WHITE : C[5]; }, 1 - ik);
            if (ik < 0.28) p.circle(tx, ty, 12 * sK * (1 - ik * 2.5), WHITE);
            flare(p, tx, ty, 36 * sK * Math.pow(1 - ik, 1.25), 1 - ik, C);
            sparkle(p, tipPt[0], tipPt[1], 12 * sK * (1 - ik), WHITE, C[5], 0.8);
          }
          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
