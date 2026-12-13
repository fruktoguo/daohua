/**
 * 10 · 清平乐 (ability.qingping-melody) · 青木灵音 · 三股青金音韵丝带飞渡 + 盛放玉莲生机阵 · 0.58s
 *
 * 高密炫酷升级版（粒子丰度提升至 110+）：
 * - 起点 origin 绽开翠金音律波纹，三条（两翠一金）高光丝绸音韵光带携飘零玉莲花瓣与星尘飞渡友方主目标；
 * - 精准抵达 primaryTarget 脚下瞬间：盛放多瓣旋转翡翠玉莲光阵 + 通透冲天白翠清辉光柱 + 20 枚破土浮升像素生机符
 *   + 65 颗上升青露与漫天闪烁星芒！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  function drawPlus(p, x, y, L, C, alpha) {
    var X = Math.round(x), Y = Math.round(y);
    for (var d = -L; d <= L; d++) {
      p.dot(X + d, Y, d === 0 ? WHITE : C[6], alpha);
      p.dot(X, Y + d, d === 0 ? WHITE : C[6], alpha);
    }
    p.glow(X, Y, 4 + L, C[4], 0.24 * alpha);
  }

  // 绘制脚底盛放的双层旋转 8 瓣翡翠玉莲光阵
  function drawLotusRing(p, cx, cy, r, rot, C, GOLD, alpha) {
    if (r < 3 || alpha <= 0.02) return;
    var petals = 8;
    for (var i = 0; i < petals; i++) {
      var a = rot + (i * TAU) / petals;
      var tipX = cx + Math.cos(a) * r * 1.24, tipY = cy + Math.sin(a) * r * 0.34;
      var lA = a - 0.29, rA = a + 0.29;
      var lx = cx + Math.cos(lA) * r * 0.64, ly = cy + Math.sin(lA) * r * 0.18;
      var rx = cx + Math.cos(rA) * r * 0.64, ry = cy + Math.sin(rA) * r * 0.18;
      p.line(lx, ly, tipX, tipY, C[6], alpha);
      p.line(rx, ry, tipX, tipY, C[4], alpha);
      p.px(tipX, tipY, i % 2 === 0 ? WHITE : GOLD[6]);
    }
  }

  FX.register({
    id: 'ability.qingping-melody',
    hotkey: '0',
    name: '清平乐',
    subtitle: '青木灵音 · 青金丝带玉莲阵',
    element: 'wood',
    elementLabel: '青木音',
    targetMode: 'singleAlly',
    glyph: '乐',
    accent: '#3ec466',
    tags: ['三股青金丝带', '八瓣玉莲光阵', '百粒甘露星芒'],
    desc: '施法者奏出三股青金音韵光带飞渡友方主目标，盛放旋转八瓣翡翠玉莲阵与满天甘露生机符。',
    duration: 0.58,
    create: function (env) {
      var C = fit(FX.PAL.heal, 8);
      var GOLD = fit(FX.PAL.gold, 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var target = env.primaryTarget || origin;
      var isSelf = origin.id === target.id;
      var sK = env.isPortrait ? 0.88 : 1.08;

      var sx = origin.x, sy = origin.y - 4 * sK;
      var tx = target.x, ty = target.y, footY = target.footY;

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, C[6], C[5], GOLD[5]] });
      var lights = new Lights();

      var pluses = [];
      for (var i = 0; i < 20; i++) {
        var a = (i / 20) * TAU + R.range(-0.18, 0.18), rad = R.range(6, 28) * sK;
        pluses.push({
          x: tx + Math.cos(a) * rad, y0: footY + Math.sin(a) * rad * 0.25,
          rise: R.range(26, 56) * sK, delay: R.range(0, 0.08),
          L: i % 3 === 0 ? 3 : 2, back: Math.sin(a) < 0, sway: R.range(0, TAU),
        });
      }

      var T_ARRIVE = 0.18;
      var t = 0, castSent = false, healed = false;

      function ribbonPoint(u, strand) {
        if (isSelf) {
          var a = u * TAU * 1.5 + (strand * TAU) / 3;
          var r = (22 - 9 * u) * sK;
          return [tx + Math.cos(a) * r, footY - u * 48 * sK + Math.sin(a) * 5];
        }
        var dx = tx - sx, dy = ty - sy, L = Math.hypot(dx, dy) || 1;
        var nx = -dy / L, ny = dx / L;
        var archBase = strand === 0 ? -26 : strand === 1 ? 22 : -4;
        var arch = Math.sin(Math.PI * u) * archBase * sK;
        var wave = Math.sin(u * Math.PI * 3.8 + strand * 2.1) * 9 * sK * Math.sin(Math.PI * u);
        return [sx + dx * u + nx * (arch + wave), sy + dy * u + ny * (arch + wave)];
      }

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          if (t < T_ARRIVE + 0.05) {
            for (var k = 0; k < 2; k++) {
              var u = clamp(t / T_ARRIVE);
              var pt = ribbonPoint(u, R.int(0, 2));
              ps.spawn(P.STAR, pt[0] + R.range(-3, 3), pt[1] + R.range(-3, 3), R.range(-24, 24), -R.range(16, 48), R.range(0.18, 0.34), R.pick([WHITE, C[6], C[5], GOLD[6]]), R.range(0.9, 2.0));
            }
          }
          if (!healed && t >= T_ARRIVE) {
            healed = true;
            env.hit({
              targetIds: [target.id],
              skin: 'heal',
              heal: Math.round(350 + R.range(-18, 40)),
              badge: '清平玉莲',
            });
            lights.add(tx, ty - 8, 52 * sK, C[4], 0.62, 0.3);
            lights.add(tx, ty - 4, 22 * sK, WHITE, 0.55, 0.08);
            // 36 缕上升青金灵露 + 26 颗漫天星芒 + 18 粒飘逸玉瓣
            for (var i = 0; i < 36; i++) {
              ps.spawn(P.MOTE, tx + R.range(-22, 22) * sK, footY - R.range(0, 14), R.range(-30, 30), -R.range(75, 195) * sK, R.range(0.2, 0.36), R.pick([WHITE, C[6], C[5], GOLD[6]]), R.range(0.8, 1.4));
            }
            for (var s = 0; s < 26; s++) {
              var aa = R.range(0, TAU), rr = R.range(6, 30) * sK;
              ps.spawn(P.STAR, tx + Math.cos(aa) * rr, footY - R.range(4, 42) * sK, Math.cos(aa) * 24, -R.range(18, 56), R.range(0.18, 0.36), R.pick([WHITE, C[6], GOLD[6]]), R.range(0.9, 2.2));
            }
            for (var e = 0; e < 18; e++) {
              ps.spawn(P.EMBER, tx + R.range(-24, 24) * sK, footY - R.range(2, 26) * sK, R.range(-32, 32), -R.range(30, 85), R.range(0.22, 0.38), C[5], R.range(1.1, 1.8));
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.18) {
            var ok = 1 - t / 0.18;
            band(p, sx, origin.footY, (10 + 16 * (1 - ok)) * sK, 0.24, 2.5 * ok, ok, C.slice(2), function (g) { return Math.sin(g) < 0; });
          }
          if (t >= T_ARRIVE) {
            var age = t - T_ARRIVE, u = clamp(age / 0.4);
            var rad = (10 + 30 * ease.outCubic(u)) * sK;
            band(p, tx, footY, rad, 0.26, Math.max(1.4, 4.8 * (1 - u)), 1 - u, C.slice(2), function (g) { return Math.sin(g) < 0; }, u < 0.18);
            drawLotusRing(p, tx, footY, rad * 0.96, t * 3.8, C, GOLD, 1 - u);
            p.glow(tx, footY - 4, 34 * sK, C[3], 0.32 * (1 - u));
            for (var i = 0; i < pluses.length; i++) {
              var pl = pluses[i];
              if (!pl.back) continue;
              var pa = age - pl.delay;
              if (pa <= 0 || pa > 0.34) continue;
              var pu = pa / 0.34;
              drawPlus(p, pl.x + Math.sin(pa * 18 + pl.sway) * 2.5, pl.y0 - pl.rise * ease.outCubic(pu), pl.L, C, 1 - pu);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.18) {
            var ok = 1 - t / 0.18;
            sparkle(p, sx, sy, 8 * sK * ok, WHITE, C[5], 0.75 * ok);
            band(p, sx, origin.footY, (10 + 16 * (1 - ok)) * sK, 0.24, 2.5 * ok, ok, C.slice(2), function (g) { return Math.sin(g) >= 0; });
          }
          // 三股青金丝绸音韵光带飞渡至友方主目标
          if (t < T_ARRIVE + 0.16) {
            var head = ease.outQuad(clamp(t / T_ARRIVE));
            var tail = smooth(0.055, T_ARRIVE + 0.16, t);
            if (head > tail) {
              for (var s = 0; s < 3; s++) {
                var steps = 16, prev = ribbonPoint(tail, s);
                for (var k = 1; k <= steps; k++) {
                  var u = tail + ((head - tail) * k) / steps, pt = ribbonPoint(u, s);
                  var vFade = Math.sin((k / steps) * Math.PI);
                  var col = s === 2 ? (vFade > 0.55 ? WHITE : GOLD[6]) : (s === 0 ? (vFade > 0.6 ? WHITE : C[6]) : C[5]);
                  p.beam(prev[0], prev[1], pt[0], pt[1], (1.4 + 2.6 * vFade) * sK, col, 0.94);
                  if (k % 4 === 0) p.glow(pt[0], pt[1], 9 * sK, s === 2 ? GOLD[5] : C[5], 0.44 * vFade);
                  prev = pt;
                }
                var tip = ribbonPoint(head, s);
                sparkle(p, tip[0], tip[1], 5.5 * sK * (1 - tail), WHITE, s === 2 ? GOLD[5] : C[6], 0.72);
              }
            }
          }
          if (t >= T_ARRIVE) {
            var age = t - T_ARRIVE, u = clamp(age / 0.4);
            var rad = (10 + 30 * ease.outCubic(u)) * sK;
            band(p, tx, footY, rad, 0.26, Math.max(1.4, 4.8 * (1 - u)), 1 - u, C.slice(2), function (g) { return Math.sin(g) >= 0; }, u < 0.18);
            // 绕体双螺旋翡翠+金韵上升灵丝，让巅峰帧清晰灵动不过曝
            for (var sp = 0; sp < 2; sp++) {
              var spSteps = 14, spPrev = null;
              for (var sk = 0; sk <= spSteps; sk++) {
                var sv = sk / spSteps;
                var sa = t * 14 + sp * Math.PI + sv * TAU * 1.4;
                var sr = rad * (0.65 - sv * 0.28);
                var spx = tx + Math.cos(sa) * sr;
                var spy = footY - sv * 54 * sK * ease.outCubic(Math.min(1, u * 1.9)) + Math.sin(sa) * 3.5;
                if (spPrev) {
                  p.line(spPrev[0], spPrev[1], spx, spy, sp === 0 ? C[6] : GOLD[6], (1 - u) * Math.sin(sv * Math.PI) * 0.95);
                }
                spPrev = [spx, spy];
              }
            }
            if (u < 0.68) {
              var bu = u / 0.68;
              var top = footY - (12 + 64 * ease.outCubic(Math.min(1, bu * 1.8))) * sK;
              var bot = footY - 52 * ease.inQuad(clamp((bu - 0.28) / 0.72)) * sK;
              if (bot > top + 2) {
                p.beam(tx, bot, tx, top, (4.2 * (1 - bu) + 1.1) * sK, function (uu, vv) { return vv < 0.42 ? WHITE : C[5]; }, (1 - bu) * 0.92);
                p.glowLine(tx, bot, tx, top, 10 * sK, C[4], 0.36 * (1 - bu));
              }
            }
            if (u < 0.34) flare(p, tx, ty, 22 * sK * (1 - u / 0.34), (1 - u / 0.34) * 0.85, C);
            for (var i = 0; i < pluses.length; i++) {
              var pl = pluses[i];
              if (pl.back) continue;
              var pa = age - pl.delay;
              if (pa <= 0 || pa > 0.34) continue;
              var pu = pa / 0.34;
              drawPlus(p, pl.x + Math.sin(pa * 18 + pl.sway) * 2.5, pl.y0 - pl.rise * ease.outCubic(pu), pl.L, C, 1 - pu);
            }
          }
          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
