/**
 * 04 · 重云 (ability.heavy-clouds) · 玄水群体剑诀 · 乌云覆阵万剑瀑 + 纵贯全敌阵破云双巨月牙 + 次目标独立X剑斩 · 0.58s
 *
 * 完整适配真实战场 2D 敌阵纵深（3v3 竖排 / 5v5 双列 / 1v1 单挑 / 竖屏全屏）：
 * - 全敌阵群体主体：
 *   ① 压境重云云海悬于最上方敌人头顶之上、横贯整片敌方半场翻涌闪雷；
 *   ② 28 柄带护手剑格的玄水巨剑密雨自重云倾泻铺满整个敌阵（6 柄最粗白热主剑集中轰穿 primaryTarget，其余 22 柄全面倾泻笼罩所有敌方单位）；
 *   ③ 两道以敌阵中心为圆心、半径纵贯全敌阵（上切最高敌首、下斩最低敌足）的超巨型湛蓝 & 冰白破云月牙巨刃横扫全场！
 * - 每个 secondaryTarget 独立受击小特效：各自爆出犀利 X 型交叉冰蓝剑痕、独立剑花星爆与四射水蓝火星！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band, zigzag = FX.zigzag, crackleBolt = FX.crackleBolt;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  // 带平方半径剪枝的高性能巨型月牙扫描绘制（即使半径 120px+ 依然极快！）
  function drawSweepArc(p, cx, cy, Rx, Ry, rot, a0, a1, W, prog, trail, ramp) {
    if (trail >= 1 || prog <= trail) return;
    var span = a1 - a0, dir = Math.sign(span) || 1;
    var ta = a0 + span * trail, L = Math.abs(span * (prog - trail));
    if (L < 0.03) return;
    var c = Math.cos(rot), sn = Math.sin(rot), n = ramp.length;
    var invRx = 1 / Math.max(1, Rx), invRy = 1 / Math.max(1, Ry);
    var normW = W / Math.max(1, Math.min(Rx, Ry));
    var rMax = 1 + 0.5 * invRx, rMin = Math.max(0.05, 1 - normW * 1.15);
    var rMax2 = rMax * rMax, rMin2 = rMin * rMin;
    var Bx = Rx + W + 2, By = Ry + W + 2;
    var age = clamp(trail * 1.1);
    p.shade(cx - Bx, cy - By, cx + Bx, cy + By, function (x, y, out) {
      var dx = x - cx, dy = y - cy;
      var lx = (dx * c + dy * sn) * invRx;
      var ly = (-dx * sn + dy * c) * invRy;
      var r2 = lx * lx + ly * ly;
      if (r2 > rMax2 || r2 < rMin2) return;
      var u = (dir * (Math.atan2(ly, lx) - ta)) % TAU;
      if (u < 0) u += TAU;
      if (u > L) return;
      var v = u / L;
      var w = normW * Math.pow(Math.sin(Math.PI * Math.pow(v, 1.7)), 0.55);
      if (w < 0.008) return;
      var r = Math.sqrt(r2);
      var q = (1 - r) / w;
      if (q < 0 || q > 1) return;
      var ci = q < 0.28 && age < 0.6 ? 0 : Math.round(q * (n - 1) * 0.74 + age * 1.9 - v * 0.78 + 0.28);
      out.c = ramp[n - 1 - clamp(ci, 0, n - 1)];
      out.a = Math.min(1, v / 0.28) * (1 - trail * 0.7);
    });
    for (var s = 0; s <= L; s += 0.34) {
      var aa = ta + dir * s;
      var elx = Math.cos(aa) * (Rx - W * 0.35), ely = Math.sin(aa) * (Ry - W * 0.35);
      p.glow(cx + elx * c - ely * sn, cy + elx * sn + ely * c, 9 + W * 0.65, ramp[n - 3], 0.32 * (1 - trail));
    }
  }

  FX.register({
    id: 'ability.heavy-clouds',
    hotkey: '4',
    name: '重云',
    subtitle: '玄水剑诀 · 压云剑瀑+全阵双月牙',
    element: 'water',
    elementLabel: '玄水剑',
    targetMode: 'allEnemies',
    glyph: '云',
    accent: '#4fc3ff',
    tags: ['全阵重云剑雨', '纵贯全阵双巨月牙', '次目标X剑斩'],
    desc: '乌云压顶横贯敌阵倾泻玄水剑瀑，继而两道纵贯全敌阵的巨型月牙剑气破云横扫，次要目标爆出交叉剑斩。',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#0a1a3d', '#133b7d', '#1b6bc4', '#349ef0', '#6cd2ff', '#c2f0ff', '#ebfbff', '#ffffff'], 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var secs = env.secondaryTargets || [];
      var allTargets = env.targets.length ? env.targets : [primary];
      var tb = env.targetBounds;
      var dir = env.dir;
      var sK = env.isPortrait ? 0.86 : 1.08;

      // 压境重云云海横悬整个敌阵正上方
      var cloudCx = tb.cx;
      var cloudY = Math.max(10, tb.headY - 14 * sK);
      var cloudSpan = Math.max(54 * sK, tb.halfW + 36 * sK);
      var clouds = [];
      for (var ci = 0; ci < 12; ci++) {
        var frac = (ci / 11) * 2 - 1;
        clouds.push({
          x: cloudCx + frac * cloudSpan + R.range(-5, 5),
          y: cloudY + Math.abs(frac) * 5 + R.range(-4, 4),
          r: R.range(13, 22) * sK,
          col: ci % 2 ? hex('#142847') : hex('#0d1b33'),
        });
      }
      var cloudZap = zigzag(R, cloudCx - cloudSpan * 0.78, cloudY, cloudCx + cloudSpan * 0.78, cloudY + 4, 0.24, 0.4);

      // 宏大玄水剑瀑密雨（26 柄带护手剑格的玄水巨剑覆盖整片敌阵！6 柄巨剑集火主目标，其余 20 柄覆盖全部敌方目标与阵地间隙）
      var swords = [];
      for (var i = 0; i < 26; i++) {
        var isCore = i < 6;
        var host = isCore ? primary : allTargets[i % allTargets.length];
        var ox = host.x + R.range(-22, 22) * sK * (isCore ? 0.45 : 1.05);
        var oy = host.footY - R.range(2, 30) * sK;
        var sl = 26 * sK * dir;
        swords.push({
          tx: ox, ty: oy,
          sx: ox - sl + R.range(-9, 9), sy: Math.min(cloudY - 2, oy - 75 * sK),
          t0: 0.04 + (i % 10) * 0.015 + R.range(0, 0.012),
          dur: 0.085,
          isCore: isCore,
          landed: false,
        });
      }

      // 两道超巨型破云月牙：横向宽幅 + 纵向大跨度直接横切纵劈整列所有敌人！
      var sweepCx = tb.cx - dir * Math.max(12, tb.halfW * 0.45);
      var sweepCy = tb.cy;
      var sweepRx = Math.min(env.w * 0.46, Math.max(48 * sK, tb.halfW + 36 * sK));
      var sweepRy = Math.min(env.h * 0.47, Math.max(42 * sK, tb.halfH + 22 * sK));

      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[6], C[4], C[3]] });
      var lights = new Lights();

      var T_SWEEP1 = 0.2, T_SWEEP2 = 0.285;
      var t = 0, castSent = false, hit1 = false, hit2 = false;

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'attack', casterId: origin.id });
          }
          for (var i = 0; i < swords.length; i++) {
            var sw = swords[i];
            if (!sw.landed && t >= sw.t0 + sw.dur) {
              sw.landed = true;
              if (sw.isCore || i % 2 === 0) lights.add(sw.tx, sw.ty, (sw.isCore ? 34 : 22) * sK, C[4], 0.68, 0.15);
              for (var k = 0; k < (sw.isCore ? 6 : 3); k++) {
                var a = -Math.PI / 2 + R.range(-1.35, 1.35), sp = R.range(90, 250) * sK;
                ps.spawn(P.SPARK, sw.tx, sw.ty, Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.12, 0.26));
              }
            }
          }
          if (!hit1 && t >= T_SWEEP1 + 0.032) {
            hit1 = true;
            env.hit({
              stop: 0.034,
              shake: 0.22,
              amp: 5.2,
              targetIds: [primary.id],
              skin: 'ice',
              damage: Math.round(365 + R.range(-20, 40)),
              crit: true,
              badge: '重云剑瀑',
            });
            lights.add(tb.cx, tb.cy, Math.max(sweepRx, sweepRy) * 1.15, C[4], 0.85, 0.26);
            lights.add(primary.x, primary.y, 44 * sK, WHITE, 0.9, 0.1);
            // 沿整片敌方阵地撒开 56 颗水蓝火星 + 16 团寒气白雾
            for (var p1 = 0; p1 < 56; p1++) {
              var host = allTargets[p1 % allTargets.length];
              var a1 = (dir > 0 ? 0 : Math.PI) + R.range(-1.2, 1.2), sp1 = R.range(130, 390) * sK;
              ps.spawn(P.SPARK, host.x + R.range(-12, 12), host.y + R.range(-16, 16), Math.cos(a1) * sp1, Math.sin(a1) * sp1, R.range(0.14, 0.3));
            }
            for (var v1 = 0; v1 < 16; v1++) {
              var vh = allTargets[v1 % allTargets.length];
              ps.spawn(P.VAPOUR, vh.x + R.range(-24, 24) * sK, vh.footY - R.range(2, 22), dir * R.range(45, 130), -R.range(10, 38), R.range(0.18, 0.32), C[5], R.range(4, 6.8) * sK);
            }
          }
          if (!hit2 && t >= T_SWEEP2 + 0.03) {
            hit2 = true;
            env.hit({
              stop: 0.028,
              shake: 0.2,
              amp: 4.8,
              targetIds: allTargets.map(function (u) { return u.id; }),
              skin: 'ice',
              damage: Math.round(255 + R.range(-15, 28)),
              badge: '破云剑气',
            });
            for (var ti = 0; ti < secs.length; ti++) {
              var su = secs[ti];
              lights.add(su.x, su.y, 44 * sK, C[5], 0.85, 0.2);
              for (var k2 = 0; k2 < 18; k2++) {
                var a2 = R.range(0, TAU), sp2 = R.range(90, 260) * sK;
                ps.spawn(k2 % 2 ? P.SPARK : P.MOTE, su.x, su.y, Math.cos(a2) * sp2, Math.sin(a2) * sp2, R.range(0.14, 0.28), R.pick([WHITE, C[6], C[4]]), 1.0);
              }
            }
            for (var st = 0; st < 22; st++) {
              var sh = allTargets[st % allTargets.length];
              ps.spawn(P.STAR, sh.x + R.range(-28, 28) * sK, sh.y + R.range(-24, 20) * sK, R.range(-30, 30), -R.range(10, 42), R.range(0.16, 0.3), R.pick([WHITE, C[6]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.09, t) * (1 - smooth(0.37, 0.56, t));
          if (ck > 0.01) {
            for (var ci = 0; ci < clouds.length; ci++) {
              var cl = clouds[ci];
              p.disc(cl.x + Math.sin(t * 10 + ci) * 2.5, cl.y, cl.r, cl.col, 0.82 * ck);
              p.disc(cl.x, cl.y + cl.r * 0.22, cl.r * 0.78, C[1], 0.44 * ck);
            }
            if (t >= 0.05 && t < 0.28) {
              crackleBolt(p, cloudZap, (1 - Math.abs(t - 0.16) / 0.12) * 0.95, C, 0.48);
            }
          }
          if (t >= T_SWEEP1 && t < 0.56) {
            var ru = clamp((t - T_SWEEP1) / 0.34);
            for (var ai = 0; ai < allTargets.length; ai++) {
              var tu = allTargets[ai];
              band(p, tu.x, tu.footY, (8 + (tu.id === primary.id ? 34 : 22) * ease.outCubic(ru)) * sK, 0.22, 3.8 * (1 - ru), 1 - ru, [C[2], C[4], C[6], WHITE], function (g) { return Math.sin(g) < 0; }, ru < 0.22);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.15) {
            var uk = 1 - t / 0.15;
            p.beam(origin.frontX, origin.y, cloudCx, cloudY + 6, 3.2 * uk * sK, function (u, v) { return v < 0.45 ? WHITE : C[5]; }, uk * 0.88);
            sparkle(p, origin.frontX, origin.y, 7.5 * uk * sK, WHITE, C[5], 0.75 * uk);
          }

          // 铺满整片敌阵的 26 柄带十字剑格玄水飞剑雨
          for (var i = 0; i < swords.length; i++) {
            var sw = swords[i], u = (t - sw.t0) / sw.dur;
            if (u < 0 || u > 1.7) continue;
            var e = ease.inQuad(clamp(u));
            var hx = sw.sx + (sw.tx - sw.sx) * e, hy = sw.sy + (sw.ty - sw.sy) * e;
            var dx = sw.tx - sw.sx, dy = sw.ty - sw.sy, L = Math.hypot(dx, dy) || 1;
            var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
            var fade = u > 1 ? 1 - (u - 1) / 0.7 : 1;
            var bLen = (sw.isCore ? 26 : 19) * sK;
            var tailX = hx - ux * bLen, tailY = hy - uy * bLen;
            p.beam(tailX, tailY, hx, hy, (sw.isCore ? 4.2 : 2.8) * sK * Math.min(1, fade * 1.4), function (bu, bv) {
              return bv < 0.45 ? WHITE : bu > 0.65 ? C[6] : C[4];
            }, fade);
            var gx = tailX + ux * 4.2 * sK, gy = tailY + uy * 4.2 * sK;
            p.line(gx - nx * 4 * sK, gy - ny * 4 * sK, gx + nx * 4 * sK, gy + ny * 4 * sK, C[6], fade);
            p.line(hx - ux * bLen * 2.1, hy - uy * bLen * 2.1, tailX, tailY, C[4], fade * 0.62);
            if (sw.isCore || i % 2 === 0) p.glowLine(tailX, tailY, hx, hy, 8 * sK, C[4], 0.42 * fade);
            if (u >= 0.95 && u < 1.4) {
              sparkle(p, sw.tx, sw.ty, (sw.isCore ? 10 : 6) * sK * (1 - (u - 0.95) / 0.45), WHITE, C[5], 0.72 * (1 - (u - 0.95) / 0.45));
            }
          }

          // 第一道纵贯全敌阵超巨型湛蓝破云月牙巨刃（从最高敌人头顶一直劈到最低敌人脚下！）
          if (t >= T_SWEEP1 && t < 0.5) {
            var su1 = (t - T_SWEEP1) / 0.3;
            var p1 = ease.outExpo(clamp(su1 / 0.22));
            var tr1 = smooth(0.28, 1.0, su1);
            var a0 = dir > 0 ? -1.95 : -1.19, a1 = dir > 0 ? 1.55 : -4.69;
            drawSweepArc(p, sweepCx, sweepCy, sweepRx, sweepRy, dir > 0 ? -0.08 : 0.08, a0, a1, 17 * sK, p1, tr1, C);
            if (su1 < 0.35) {
              for (var ai2 = 0; ai2 < allTargets.length; ai2++) {
                var tu2 = allTargets[ai2];
                band(p, tu2.x, tu2.footY, (8 + (tu2.id === primary.id ? 34 : 22) * ease.outCubic(su1)) * sK, 0.22, 3.8 * (1 - su1), 1 - su1, [C[2], C[4], C[6], WHITE], function (g) { return Math.sin(g) >= 0; }, su1 < 0.2);
              }
            }
          }

          // 第二道冰白逆扫纵贯全阵巨月牙
          if (t >= T_SWEEP2 && t < 0.58) {
            var su2 = (t - T_SWEEP2) / 0.295;
            var p2 = ease.outExpo(clamp(su2 / 0.22));
            var tr2 = smooth(0.26, 1.0, su2);
            var b0 = dir > 0 ? 1.5 : -4.64, b1 = dir > 0 ? -2.0 : -1.14;
            drawSweepArc(p, sweepCx + dir * 4, sweepCy, sweepRx * 1.08, sweepRy * 1.04, dir > 0 ? 0.1 : -0.1, b0, b1, 13.5 * sK, p2, tr2, [C[3], C[5], C[6], WHITE, WHITE]);
            if (su2 > 0.05 && su2 < 0.45) {
              var fk2 = 1 - (su2 - 0.05) / 0.4;
              flare(p, primary.x, primary.y, 34 * sK * fk2, fk2, C);
            }
          }

          // 每个次要目标独立受击小特效：锐利 X 型交叉冰蓝剑痕 + 独立星爆
          if (t >= T_SWEEP2 + 0.02 && t < 0.58) {
            var xu = clamp((t - (T_SWEEP2 + 0.02)) / 0.27);
            var xf = 1 - xu;
            var xLen = 20 * sK * ease.outExpo(clamp(xu / 0.22));
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              p.beam(su.x - xLen, su.y - xLen * 0.72, su.x + xLen, su.y + xLen * 0.72, (3.8 * xf + 0.6) * sK, function (u, v) { return v < 0.5 ? WHITE : C[5]; }, xf);
              p.beam(su.x + xLen, su.y - xLen * 0.72, su.x - xLen, su.y + xLen * 0.72, (3.2 * xf + 0.5) * sK, function (u, v) { return v < 0.5 ? WHITE : C[6]; }, xf);
              p.glow(su.x, su.y, 26 * sK, C[4], 0.46 * xf);
              if (xu < 0.45) flare(p, su.x, su.y, 19 * sK * (1 - xu / 0.45), 1 - xu / 0.45, C);
            }
          }

          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
