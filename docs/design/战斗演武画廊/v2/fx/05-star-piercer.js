/**
 * 05 · 贯星 (ability.star-piercer) · 金行巅峰剑诀 · 贯天白金星枪 + 超新星核爆 + 折射连环刺 · 0.58s
 *
 * 炫酷高密粒子升级版：
 * - 起点剑尖展开旋转六芒星金阵 + 36 股星丝极速坍缩；
 * - 主贯星光枪升级为「纯白极光枪刃 + 鎏金高热层 + 炫紫星云外鞘 + 3股螺旋星链 + 5道垂直音爆星环 + 沿途星尘」；
 * - 主目标 primaryTarget 处奇点闪缩 → 超新星破星巨爆（双冲击环 + 巨型星芒 + 80+ 紫金火花与星晶）；
 * - 折射至 secondaryTargets[0..1] 的次级光枪更锐利高亮，并在每个次要目标处独立爆开穿透星环与紫金火花！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, flare = FX.flare, sparkle = FX.sparkle, ringFast = FX.ringFast, unlight = FX.unlight;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  function drawStarLance(p, x0, y0, x1, y1, prog, fade, width, C, t, sK, ringCount) {
    if (prog <= 0.01 || fade <= 0.01) return;
    var dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    var ex = x1 + ux * 22 * sK, ey = y1 + uy * 22 * sK;
    var curX = x0 + (ex - x0) * prog, curY = y0 + (ey - y0) * prog;

    // 外层紫金星云辉光鞘 + 主光枪
    p.beam(x0, y0, curX, curY, width * 1.45 * fade, C[3], fade * 0.45);
    p.beam(x0, y0, curX, curY, width * fade, function (u, v) {
      return v < 0.4 ? WHITE : v < 0.68 ? C[6] : v < 0.88 ? C[4] : C[2];
    }, fade);
    p.glowLine(x0, y0, curX, curY, width * 2.5, C[4], 0.72 * fade);

    // 三股高速螺旋紫金星链缠绕枪身
    var steps = 22;
    for (var s = 0; s < 3; s++) {
      var phaseOff = (s * TAU) / 3;
      var pxPrev = x0, pyPrev = y0;
      for (var i = 1; i <= steps; i++) {
        var u = (i / steps) * prog;
        var amp = width * 0.95 * Math.sin(Math.PI * u) * fade;
        var ph = u * 18 - t * 50 + phaseOff;
        var bx = x0 + (ex - x0) * u + nx * Math.sin(ph) * amp;
        var by = y0 + (ey - y0) * u + ny * Math.sin(ph) * amp;
        p.line(pxPrev, pyPrev, bx, by, s === 0 ? WHITE : s === 1 ? C[6] : C[3], fade * 0.92);
        pxPrev = bx; pyPrev = by;
      }
    }

    if (prog > 0.12) {
      sparkle(p, curX, curY, (width * 1.2 + 4) * fade, WHITE, C[5], 0.88 * fade);
    }

    // 沿途垂直音爆星环（连续细线闭合椭圆环，高密下丝滑锐利）
    for (var ri = 0; ri < ringCount; ri++) {
      var ru = 0.16 + (ri / Math.max(1, ringCount)) * 0.72;
      if (prog < ru) continue;
      var rad = width * 1.0 + (1 - fade) * 16 * sK;
      var rx = x0 + (ex - x0) * ru, ry = y0 + (ey - y0) * ru;
      var rSeg = 18, rCol = fade > 0.6 ? WHITE : C[5];
      var prevRx = rx + nx * rad, prevRy = ry + ny * rad;
      for (var rsi = 1; rsi <= rSeg; rsi++) {
        var a = (rsi / rSeg) * TAU;
        var nrx = rx + nx * Math.cos(a) * rad + ux * Math.sin(a) * rad * 0.25;
        var nry = ry + ny * Math.cos(a) * rad + uy * Math.sin(a) * rad * 0.25;
        p.line(prevRx, prevRy, nrx, nry, rCol, fade);
        prevRx = nrx; prevRy = nry;
      }
    }
  }

  FX.register({
    id: 'ability.star-piercer',
    hotkey: '5',
    name: '贯星',
    subtitle: '金行绝学 · 贯天光枪折射',
    element: 'metal',
    elementLabel: '星金剑',
    targetMode: 'chain',
    glyph: '星',
    accent: '#ffd98a',
    tags: ['三螺旋星枪', '超新星核爆', '次目标折射刺'],
    desc: '剑尖星阵聚能迸射三螺旋白金光枪洞穿主目标引爆超新星，并闪电折射贯刺次要目标。',
    duration: 0.58,
    create: function (env) {
      var C = fit(FX.PAL.star, 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var chainTargets = (env.secondaryTargets || []).slice(0, 2);
      var sK = env.isPortrait ? 0.86 : 1.05;

      var sx = origin.frontX, sy = origin.y - 2;
      var tx = primary.x, ty = primary.y - 2;

      var ps = new Particles({ rng: R, ground: function () { return primary.footY; }, sparks: [WHITE, C[6], C[5], C[3]] });
      var lights = new Lights();

      var T_FIRE = 0.095, T_HIT = 0.14, T_BURST = 0.2, T_CHAIN = 0.255;
      var t = 0, castSent = false, hitMain = false, burstMain = false, chainHit = [false, false];

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'attack', casterId: origin.id });
          }
          if (t < T_FIRE) {
            for (var s0 = 0; s0 < 2; s0++) {
              var a = R.range(0, TAU), D = R.range(16, 40) * sK;
              var px = sx + Math.cos(a) * D, py = sy + Math.sin(a) * D;
              var dl = Math.hypot(sx - px, sy - py) || 1, v = dl * 11;
              ps.spawn(P.STREAK, px, py, ((sx - px) / dl) * v, ((sy - py) / dl) * v, 0.075, R.pick([WHITE, C[6], C[4]]));
            }
          }
          if (!hitMain && t >= T_HIT) {
            hitMain = true;
            env.hit({
              stop: 0.036,
              shake: 0.2,
              amp: 5.4,
              targetIds: [primary.id],
              skin: 'gold',
              damage: Math.round(660 + R.range(-30, 60)),
              crit: true,
              badge: '贯星洞穿',
            });
            lights.add(tx, ty, 78 * sK, C[5], 1.0, 0.26);
            lights.add(tx, ty, 36 * sK, WHITE, 1.0, 0.09);
            var ang = Math.atan2(ty - sy, tx - sx);
            // 沿贯穿轴喷射 42 颗高初速穿透星火 + 沿途遗留 24 颗璀璨星尘
            for (var i = 0; i < 42; i++) {
              var aa = ang + R.range(-0.95, 0.95), sp = R.range(150, 440) * sK;
              ps.spawn(P.SPARK, tx, ty, Math.cos(aa) * sp, Math.sin(aa) * sp, R.range(0.15, 0.34));
            }
            for (var st = 0; st < 24; st++) {
              var frac = R.range(0.05, 1.08);
              ps.spawn(P.STAR, sx + (tx - sx) * frac + R.range(-7, 7), sy + (ty - sy) * frac + R.range(-7, 7), R.range(-25, 25), -R.range(8, 35), R.range(0.16, 0.34), R.pick([WHITE, C[6], C[4]]), R.range(0.8, 2.0));
            }
          }
          if (!burstMain && t >= T_BURST) {
            burstMain = true;
            lights.add(tx, ty, 90 * sK, C[4], 1.0, 0.28);
            for (var j = 0; j < 44; j++) {
              var a2 = R.range(0, TAU), sp2 = R.range(90, 320) * sK;
              ps.spawn(j % 2 ? P.MOTE : P.SPARK, tx, ty, Math.cos(a2) * sp2, Math.sin(a2) * sp2, R.range(0.16, 0.34), R.pick([WHITE, C[6], C[5], C[3]]), R.range(0.8, 1.6));
            }
          }
          for (var ci = 0; ci < chainTargets.length; ci++) {
            var hitAt = T_CHAIN + ci * 0.05 + 0.032;
            if (!chainHit[ci] && t >= hitAt) {
              chainHit[ci] = true;
              var cu = chainTargets[ci];
              env.hit({
                shake: 0.14,
                amp: 3.2,
                targetIds: [cu.id],
                skin: 'gold',
                damage: Math.round(390 + R.range(-25, 40)),
                badge: '连环贯星',
              });
              lights.add(cu.x, cu.y, 54 * sK, C[5], 0.9, 0.22);
              lights.add(cu.x, cu.y, 24 * sK, WHITE, 0.9, 0.08);
              var cAng = Math.atan2(cu.y - ty, cu.x - tx);
              for (var k = 0; k < 24; k++) {
                var ak = cAng + R.range(-1.05, 1.05), spk = R.range(115, 340) * sK;
                ps.spawn(k % 3 === 0 ? P.MOTE : P.SPARK, cu.x, cu.y, Math.cos(ak) * spk, Math.sin(ak) * spk, R.range(0.14, 0.28), R.pick([WHITE, C[6], C[4]]), 1.1);
              }
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < T_FIRE + 0.06) {
            var ck = clamp(t / T_FIRE), cf = 1 - smooth(T_FIRE, T_FIRE + 0.06, t);
            ringFast(p, sx, sy, (20 - 15 * ck) * sK, 2.2, C[5], cf);
            ringFast(p, sx, sy, (11 - 6 * ck) * sK, 1.4, WHITE, cf);
            sparkle(p, sx, sy, (4 + 8 * ck * ck) * sK * cf, WHITE, C[4], 0.9 * cf);
            p.glow(sx, sy, 30 * sK, C[4], 0.65 * cf);
          }

          // 主贯星光枪：origin -> primaryTarget
          if (t >= T_FIRE && t < 0.37) {
            var lu = t - T_FIRE;
            var prog = ease.outExpo(clamp(lu / 0.044));
            var fade = 1 - smooth(0.085, 0.275, lu);
            drawStarLance(p, sx, sy, tx, ty, prog, fade, 10 * sK, C, t, sK, 5);
          }

          // 主目标体内奇点坍缩 -> 超新星破星巨爆
          if (t >= T_HIT && t < T_BURST) {
            var ku = (t - T_HIT) / (T_BURST - T_HIT), rr = (14 - 10 * ku) * sK;
            p.circle(tx, ty, rr, C[0]);
            ringFast(p, tx, ty, rr + 2.5, 2.0, WHITE, 1);
            unlight(p, tx - rr, ty - rr, tx + rr, ty + rr, function (x, y) { return Math.hypot(x - tx, y - ty) < rr - 0.5; });
            p.glow(tx, ty, 38 * sK, C[4], 0.72);
          } else if (t >= T_BURST && t < 0.46) {
            var bu = (t - T_BURST) / 0.26;
            ringFast(p, tx, ty, (6 + 40 * ease.outCubic(bu)) * sK, Math.max(1.4, 4.8 * (1 - bu)), bu < 0.3 ? WHITE : C[6], 1 - bu);
            ringFast(p, tx, ty, (3 + 25 * ease.outCubic(bu)) * sK, Math.max(1.0, 2.8 * (1 - bu)), C[4], (1 - bu) * 0.9);
            if (bu < 0.3) p.circle(tx, ty, 12 * sK * (1 - bu * 2.5), WHITE);
            flare(p, tx, ty, 42 * sK * Math.pow(1 - bu, 1.25), 1 - bu, C);
          }

          // 次级折射贯星光枪：primaryTarget -> secondaryTargets[0..1]
          for (var ci = 0; ci < chainTargets.length; ci++) {
            var startT = T_CHAIN + ci * 0.05;
            if (t >= startT && t < startT + 0.25) {
              var cu = chainTargets[ci], clu = t - startT;
              var cProg = ease.outExpo(clamp(clu / 0.04));
              var cFade = 1 - smooth(0.065, 0.25, clu);
              drawStarLance(p, tx, ty, cu.x, cu.y, cProg, cFade, 7.2 * sK, C, t + ci * 2, sK, 2);
              if (clu >= 0.036 && clu < 0.22) {
                var ck2 = (clu - 0.036) / 0.184;
                ringFast(p, cu.x, cu.y, (5 + 26 * ease.outCubic(ck2)) * sK, 2.6 * (1 - ck2), ck2 < 0.3 ? WHITE : C[5], 1 - ck2);
                flare(p, cu.x, cu.y, 28 * sK * Math.pow(1 - ck2, 1.3), 1 - ck2, C);
              }
            }
          }

          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
