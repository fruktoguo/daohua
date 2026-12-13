/**
 * 07 · 轰炎 (ability.blazing-blast) · 烈火群攻 · 遮天红莲巨陨砸中主目标 + 吞没全敌阵的超级红莲火海爆震 + 次目标独立溅爆 · 0.60s
 *
 * 完整适配真实战场 2D 敌阵纵深（3v3 竖排 / 5v5 双列 / 1v1 单挑 / 竖屏全屏）：
 * - 全敌阵群体主体：
 *   高空一颗遮天巨型红莲陨火彗星拖着炽红翻滚火尾精准重砸 primaryTarget → 引爆足以吞没整片敌方阵地的
 *   超级红莲爆炎核爆（三层扩张半径覆盖整个敌阵纵深的烈焰冲击波环 + 铺满全敌阵的 46 团翻滚爆炎火球海
 *   + 105 颗纵横全阵弹跳火星余烬 + 28 块翻滚岩石 + 铺满全敌阵的焦土灼地与火山黑烟）！
 * - 每个 secondaryTarget 独立受击小特效：红莲火海吞没刹那，各自独立爆出灼热红莲溅爆炎环、十字火闪与局部火球！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Bits = FX.Bits, Lights = FX.Lights, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, scorchFloor = FX.scorchFloor;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex, mix = FX.mix, scale = FX.scale, rgb = FX.rgb;

  var OUTLINE = hex('#1a1422'), WARM = rgb(255, 176, 96);

  function drawBlastRock(p, b, st) {
    var r = 0.6 + b.s * 0.72, fade = Math.min(1, b.life / 0.18);
    var lx = Math.cos(b.a) * r * 0.4, ly = Math.sin(b.a) * r * 0.4;
    p.shade(b.x - r - 1, b.y - r - 1, b.x + r + 1, b.y + r + 1, function (x, y, out) {
      var dx = x - b.x, dy = y - b.y, d = Math.hypot(dx * 1.15, dy);
      if (d > r + 0.9) return;
      var lit = dx * lx + dy * ly;
      out.c = d > r ? OUTLINE : lit < -0.4 ? st.light : lit > 0.6 ? st.shade : st.body;
      out.a = fade;
    });
  }

  FX.register({
    id: 'ability.blazing-blast',
    hotkey: '7',
    name: '轰炎',
    subtitle: '烈火群攻 · 红莲巨陨全阵核爆',
    element: 'fire',
    elementLabel: '爆炎',
    targetMode: 'allEnemies',
    glyph: '轰',
    accent: '#ff8a2a',
    tags: ['遮天红莲巨陨', '吞没全阵炎海', '次目标热浪溅爆'],
    desc: '高空遮天红莲巨陨轰砸主目标，引爆吞噬整片敌方阵地的超级红莲火海与冲击波，次要目标再爆独立炎环。',
    duration: 0.6,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var secs = env.secondaryTargets || [];
      var allTargets = env.targets.length ? env.targets : [primary];
      var tb = env.targetBounds;
      var dir = env.dir;
      var sK = env.isPortrait ? 0.88 : 1.12;

      var stBase = hex('#5b4d6e');
      var st = {
        light: mix(scale(stBase, 1.35), WHITE, 0.08),
        body: stBase,
        shade: scale(stBase, 0.64),
        dust: mix(scale(stBase, 1.2), rgb(150, 140, 150), 0.3),
      };

      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var rocks = new Bits({ ground: function () { return tb.footY; } });
      var lights = new Lights();

      // 巨陨锁定砸中 primaryTarget，但引爆的超级红莲火海按整片敌方阵地 2D 跨度完全覆盖！
      var tx = primary.x, ty = primary.y, footY = primary.footY;
      var sx = tx - dir * 72 * sK, sy = Math.max(2, ty - 110 * sK);
      // 计算从主目标到最远敌方边缘的真实距离，保证冲击波环和火海 100% 吞没最远的敌人！
      var maxDist = 48 * sK;
      for (var di = 0; di < allTargets.length; di++) {
        var du = allTargets[di];
        var dd = Math.hypot(du.x - tx, du.y - ty) + 28 * sK;
        if (dd > maxDist) maxDist = dd;
      }
      var blastWaveR = Math.min(Math.max(env.w, env.h) * 0.68, maxDist);
      var coreRad = Math.min(34 * sK, Math.max(22 * sK, tb.halfW * 0.65));

      var T_BOOM = 0.16, T_SEC = 0.225;
      var t = 0, castSent = false, boomed = false, secBoomed = false;

      function meteorPos(tt) {
        var q = clamp(tt / T_BOOM), e = ease.inQuad(q);
        return [sx + (tx - sx) * e, sy + (ty - sy) * e, q];
      }

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + rocks.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          if (t < T_BOOM) {
            var pos = meteorPos(t);
            for (var ti = 0; ti < 3; ti++) {
              ps.spawn(P.FIRE, pos[0] + R.range(-7, 7), pos[1] + R.range(-7, 7), -dir * R.range(20, 65), -R.range(25, 70), R.range(0.12, 0.24), 0, R.range(5, 9) * sK, 0, R.chance(0.45) ? PF.SMOKES : 0);
            }
            ps.spawn(P.SPARK, pos[0], pos[1], -dir * R.range(45, 120), -R.range(45, 130), R.range(0.14, 0.28));
          }
          // 唯一主核爆砸中主目标瞬间，红莲火海全面吞噬整片敌方阵地！
          if (!boomed && t >= T_BOOM) {
            boomed = true;
            env.hit({
              stop: 0.044,
              shake: 0.28,
              amp: 6.8,
              targetIds: [primary.id],
              skin: 'burn',
              damage: Math.round(510 + R.range(-25, 50)),
              crit: true,
              badge: '红莲灭世爆',
            });
            lights.add(tx, ty, blastWaveR * 0.95, WARM, 0.95, 0.34);
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.45, F[4], 0.8, 0.32);
            lights.add(tx, ty, coreRad * 2.2, WHITE, 1.0, 0.1);
            // 铺满整个敌方阵地的 42 团连片翻滚爆炎火球海 + 冲天蘑菇云火柱！
            for (var i = 0; i < 42; i++) {
              var host = i < 20 ? primary : allTargets[i % allTargets.length];
              var a = R.range(0, TAU), sp = R.range(70, 290) * sK;
              var bx = host.x + R.range(-tb.halfW * 0.7, tb.halfW * 0.7);
              var by = host.y + R.range(-22, 18) * sK;
              ps.spawn(P.FIRE, bx, by, Math.cos(a) * sp, Math.sin(a) * sp * 0.85 - 50, R.range(0.16, 0.34), 0, R.range(coreRad * 0.32, coreRad * 0.62), 0, R.chance(0.55) ? (PF.SMOKES | PF.BIG) : 0);
            }
            for (var col = 0; col < 10; col++) {
              ps.spawn(P.FIRE, tx + R.range(-12, 12), ty, R.range(-35, 35), -R.range(150, 290) * sK, R.range(0.22, 0.38), 0, R.range(coreRad * 0.36, coreRad * 0.56), 0, PF.SMOKES | PF.BIG);
            }
            // 纵横全阵 86 颗高速弹跳火星 + 32 颗余烬 + 26 块翻滚岩石 + 18 团覆盖全阵的黑烟
            for (var i2 = 0; i2 < 86; i2++) {
              var sh = i2 < 40 ? primary : allTargets[i2 % allTargets.length];
              var a2 = R.range(0, TAU), sp2 = R.range(140, 460) * sK;
              ps.spawn(P.SPARK, sh.x + R.range(-10, 10), sh.y + R.range(-10, 10), Math.cos(a2) * sp2, Math.sin(a2) * sp2 - 65, R.range(0.16, 0.38));
            }
            for (var i3 = 0; i3 < 32; i3++) {
              ps.spawn(P.EMBER, tb.cx + R.range(-tb.halfW * 1.1, tb.halfW * 1.1), R.range(tb.headY, tb.footY), R.range(-95, 95), -R.range(50, 145), R.range(0.22, 0.42), F[3], R.range(1.2, 2.3));
            }
            for (var i4 = 0; i4 < 26; i4++) {
              var rh = i4 < 12 ? primary : allTargets[i4 % allTargets.length];
              rocks.add({
                kind: B.CHUNK, x: rh.x + R.range(-14, 14), y: rh.footY - 3,
                vx: R.range(-180, 180) * sK, vy: -R.range(140, 320) * sK,
                g: 1.25, drag: 0.38, bounce: 0.32, life: R.range(0.28, 0.42), a: R.range(0, TAU), va: R.range(-18, 18), s: R.int(1, 3),
              });
            }
            for (var i5 = 0; i5 < 18; i5++) {
              var sm = allTargets[i5 % allTargets.length];
              var sd = R.sign();
              ps.spawn(P.SMOKE, sm.x + sd * R.range(4, 20), sm.footY - 3, sd * R.range(60, 195) * sK, -R.range(12, 42), R.range(0.24, 0.4), st.dust, R.range(5, 8.5) * sK, 0, PF.BIG);
            }
          }
          // 每个次要目标独立热浪溅爆小特效
          if (!secBoomed && secs.length && t >= T_SEC) {
            secBoomed = true;
            env.hit({
              shake: 0.16,
              amp: 3.4,
              targetIds: secs.map(function (u) { return u.id; }),
              skin: 'burn',
              damage: Math.round(280 + R.range(-18, 30)),
              badge: '炎海溅爆',
            });
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              lights.add(su.x, su.y, 46 * sK, F[4], 0.85, 0.24);
              for (var k = 0; k < 18; k++) {
                var ak = R.range(0, TAU), spk = R.range(85, 240) * sK;
                ps.spawn(P.SPARK, su.x, su.y, Math.cos(ak) * spk, Math.sin(ak) * spk - 40, R.range(0.14, 0.3));
              }
              for (var sf = 0; sf < 6; sf++) {
                ps.spawn(P.FIRE, su.x + R.range(-6, 6), su.y + R.range(-6, 6), R.range(-50, 50), -R.range(40, 100), R.range(0.14, 0.26), 0, R.range(3.2, 5.4) * sK, 0, PF.SMOKES);
              }
            }
          }
          rocks.update(dt);
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t < T_BOOM) {
            var wk = clamp(t / T_BOOM);
            band(p, tx, footY, (36 - 14 * wk) * sK, 0.22, 2.8, 0.45 + 0.55 * wk, [F[1], F[3], F[5], WHITE]);
          } else {
            var age = t - T_BOOM, fade = 1 - smooth(0.2, 0.42, age);
            // 焦土灼地覆满每一位受击目标脚下！
            for (var ai = 0; ai < allTargets.length; ai++) {
              var tu = allTargets[ai];
              scorchFloor(p, tu.x, tu.footY, (tu.id === primary.id ? coreRad * 1.55 : coreRad * 0.95), 1 - clamp(age / 0.36), fade, 5);
            }
            var rk = age / 0.3;
            if (rk < 1) {
              band(p, tb.cx, tb.footY, Math.max(coreRad * 3.2, tb.halfW * 2.2) * ease.outCubic(rk), 0.22, Math.max(1.5, 6.8 * (1 - rk)), 1.15 - rk, [F[1], F[3], F[5], WHITE], function (g) { return Math.sin(g) < 0; }, rk < 0.25);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.14) {
            var pu = t / 0.14, px = origin.frontX + dir * 20 * pu * sK;
            p.ring(px, origin.y, (10 + 14 * pu) * sK, 2.8 * (1 - pu), F[5], 1 - pu);
            p.glow(origin.frontX, origin.y, 32 * sK, F[4], 0.6 * (1 - pu));
          }
          // 唯一遮天超级红莲巨陨彗星本体
          if (t < T_BOOM) {
            var pos = meteorPos(t), prev = meteorPos(Math.max(0, t - 0.048)), r = 15.5 * sK;
            p.beam(prev[0], prev[1], pos[0], pos[1], r * 1.55, function (u, v) { return v < 0.42 ? WHITE : v < 0.72 ? F[5] : F[3]; }, 0.96);
            p.circle(pos[0], pos[1], r, F[2]);
            p.circle(pos[0], pos[1], r * 0.76, F[5]);
            p.circle(pos[0], pos[1], r * 0.46, WHITE);
            p.glow(pos[0], pos[1], r * 4.2, F[4], 0.85);
          }
          // 吞没整片敌方阵地的三层巨型红莲冲击波环 + 主目标过曝核爆球
          if (t >= T_BOOM) {
            var age = t - T_BOOM, rk = age / 0.32;
            if (rk < 1) {
              var eRk = ease.outCubic(rk);
              band(p, tb.cx, tb.footY, Math.max(coreRad * 3.2, tb.halfW * 2.2) * eRk, 0.22, Math.max(1.5, 6.8 * (1 - rk)), 1.15 - rk, [F[1], F[3], F[5], WHITE], function (g) { return Math.sin(g) >= 0; }, rk < 0.25);
              // 外层超巨型红莲冲击环直接横跨扫过全部敌方单位！
              p.ring(tx, ty, coreRad * 0.5 + blastWaveR * eRk, Math.max(1.4, 5.2 * (1 - rk)), rk < 0.24 ? WHITE : F[5], 1 - rk);
              p.ring(tx, ty, coreRad * 0.3 + blastWaveR * 0.68 * eRk, Math.max(1.2, 3.6 * (1 - rk)), F[3], (1 - rk) * 0.92);
              p.ring(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.12 * eRk, Math.max(1.2, 3.0 * (1 - rk)), F[4], (1 - rk) * 0.8);
            }
            if (age < 0.11) {
              var fk = 1 - age / 0.11, rr = coreRad * (1.1 + 0.45 * fk);
              p.circle(tx, ty, rr + 2.5, F[2]);
              p.circle(tx, ty, rr, F[6]);
              p.circle(tx, ty, rr * 0.65, WHITE);
              flare(p, tx, ty, coreRad * 2.8 * fk, fk, F);
            }
          }
          // 每个次要目标独立热浪溅爆小炎环 + 十字火闪
          if (t >= T_SEC && t < 0.56) {
            var suAge = (t - T_SEC) / 0.335;
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              p.ring(su.x, su.y, (6 + 22 * ease.outCubic(suAge)) * sK, Math.max(1.1, 3.0 * (1 - suAge)), suAge < 0.28 ? WHITE : F[5], 1 - suAge);
              if (suAge < 0.34) flare(p, su.x, su.y, 20 * sK * (1 - suAge / 0.34), 1 - suAge / 0.34, F);
            }
          }
          for (var ri = 0; ri < rocks.list.length; ri++) drawBlastRock(p, rocks.list[ri], st);
          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
