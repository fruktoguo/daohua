/**
 * 08 · 坠岳 (ability.zhuiyue) · 厚土群攻 · 覆压整片敌方半场的遮天三峰巨岳印 + 全阵熔金地裂 + 次目标独立冲天岩刺 · 0.60s
 *
 * 完整适配真实战场 2D 敌阵纵深（3v3 竖排 / 5v5 双列 / 1v1 单挑 / 竖屏全屏）：
 * - 全敌阵群体主体：
 *   施法者头顶亮起鎏金八卦土印 → 一座体量足以镇压整片敌方阵地的宏伟三峰连岳山印自天穹砸落
 *   （半宽覆盖全敌阵横向、山体纵高横压从最高敌人到最低敌人的整条战线！），携音爆气流重砸敌阵地面！
 *   落地瞬间：沿整片敌方阵地所有目标脚下撕开纵横熔金大地裂网 + 36 块翻滚刻面巨岩 + 72 碎砾 + 34 颗熔金火星 + 席卷全阵的低空尘暴！
 * - 每个 secondaryTarget 独立受击小特效：各自脚下爆裂冲起锋利高耸的刻面破土岩刺柱 + 专属碎石星闪！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Bits = FX.Bits, Lights = FX.Lights, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band, stoneShape = FX.stoneShape, drawRock = FX.drawRock;
  var drawSpike = FX.drawSpike, spikeLook = FX.spikeLook, floorCrack = FX.floorCrack;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex, mix = FX.mix;

  // 高性能遮天三峰连岳山印渲染（高密物理像素超采样直写，4× 精细岩层肌理与鎏金棱边！）
  function drawMountainSeal(p, cx, baseY, w, h, S, G, alpha, heroWhite) {
    if (alpha <= 0.02) return;
    var rs = p.resScale || 1, invRs = 1 / rs;
    var x0 = Math.max(0, Math.floor((cx - w) * rs)), x1 = Math.min(p.w - 1, Math.ceil((cx + w) * rs));
    var y0 = Math.max(0, Math.floor((baseY - h) * rs)), y1 = Math.min(p.h - 1, Math.ceil(baseY * rs));
    var invW = 1 / Math.max(1, w), invH = 1 / Math.max(1, h);
    var Cbuf = p.C, pw = p.w;
    for (var py = y0; py <= y1; py++) {
      var ly = (py + 0.5) * invRs;
      var u = (baseY - ly) * invH;
      if (u < 0 || u > 1) continue;
      var rowOff = py * pw;
      for (var px = x0; px <= x1; px++) {
        var lx = (px + 0.5) * invRs;
        var nx = (lx - cx) * invW;
        var anx = nx < 0 ? -nx : nx;
        if (anx > 1) continue;
        // 巍峨雄浑三峰连岳轮廓（主峰宽阔厚重如泰山，左右侧峰错落连绵覆压全场，杜绝尖塔感）
        var mainP = 1 - Math.pow(Math.abs(nx - 0.04) / 0.72, 1.35);
        var leftP = 0.72 - Math.pow(Math.abs(nx + 0.56) / 0.56, 1.3);
        var rightP = 0.78 - Math.pow(Math.abs(nx - 0.58) / 0.54, 1.3);
        var th = mainP > leftP ? (mainP > rightP ? mainP : rightP) : (leftP > rightP ? leftP : rightP);
        if (u > th) continue;
        var col;
        if (heroWhite) {
          col = WHITE;
        } else {
          var isEdge = (th - u) * h < 1.8 || u * h < 1.8 || anx > 0.945;
          if (isEdge) col = u > 0.5 ? G[4] : u > 0.18 ? G[3] : S[0];
          else if (nx < 0.04) col = u > 0.6 ? S[7] : u > 0.28 ? S[5] : S[4];
          else col = u > 0.6 ? S[4] : u > 0.28 ? S[3] : S[2];
          if (!isEdge && ((Math.floor(ly + lx * 0.22)) & 7) === 0) col = S[1];
          if (!isEdge && Math.abs(nx - 0.04) < 0.032 && u > 0.2 && u < 0.88) col = G[3];
        }
        if (alpha >= 0.94) {
          Cbuf[rowOff + px] = col;
        } else {
          p.put(px, py, col, alpha);
        }
      }
    }
  }

  FX.register({
    id: 'ability.zhuiyue',
    hotkey: '8',
    name: '坠岳',
    subtitle: '厚土群攻 · 擎天巨岳覆压全阵',
    element: 'earth',
    elementLabel: '厚土',
    targetMode: 'allEnemies',
    glyph: '岳',
    accent: '#d8a657',
    tags: ['覆阵三峰巨岳印', '全阵熔金大裂谷', '次目标冲岩刺'],
    desc: '八卦土印凝成覆压整片敌方阵地的遮天三峰巨岳重砸而下，全阵地裂崩岩，次要目标脚下冲起锋利岩刺。',
    duration: 0.6,
    create: function (env) {
      var S = fit(FX.PAL.earth, 8);
      var G = fit(FX.PAL.magma, 5);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var secs = env.secondaryTargets || [];
      var allTargets = env.targets.length ? env.targets : [primary];
      var tb = env.targetBounds;
      var sK = env.isPortrait ? 0.86 : 1.12;

      var DUST = mix(S[6], hex('#8c8494'), 0.45);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, G[4], G[3], G[2]] });
      var bits = new Bits({ ground: function () { return tb.footY; } });
      var lights = new Lights();

      // 宏伟巨岳印横向与纵向动态适配整片敌方阵地，一山镇压全场！
      var sealCx = tb.cx;
      var sealW = Math.min(env.w * 0.45, Math.max(52 * sK, tb.halfW + 34 * sK));
      var sealH = Math.min(env.h * 0.5, Math.max(62 * sK, tb.spanH * 0.56 + 18 * sK));
      var landY = Math.min(env.h - 4, tb.footY + 4);
      var startY = Math.max(12, tb.headY + 12);
      var T_FALL = 0.032, T_LAND = 0.178, T_SEC = 0.24;

      // 每位受击目标脚下都撕开熔金地裂，形成贯穿整片敌方阵地的地动山摇！
      var targetCracks = allTargets.map(function (u) {
        var isP = u.id === primary.id;
        return {
          u: u,
          list: [
            floorCrack(R, -1, (isP ? 46 : 28) * sK),
            floorCrack(R, 1, (isP ? 48 : 30) * sK),
          ],
        };
      });
      var secSpikes = secs.map(function (su) {
        return { u: su, look: spikeLook(R), h: 34 * sK, w: 13 * sK, lean: R.range(-4, 4) };
      });

      var t = 0, castSent = false, landed = false, secDone = false;

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + bits.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          if (!landed && t >= T_LAND) {
            landed = true;
            env.hit({
              stop: 0.044,
              shake: 0.28,
              amp: 6.8,
              targetIds: [primary.id],
              skin: 'gold',
              damage: Math.round(555 + R.range(-25, 50)),
              crit: true,
              badge: '擎天镇岳',
            });
            lights.add(sealCx, tb.cy, Math.max(sealW, sealH) * 1.1, G[2], 0.9, 0.3);
            lights.add(primary.x, primary.y, 44 * sK, WHITE, 0.95, 0.09);
            // 沿整片敌方阵地狂甩 34 块翻滚刻面巨岩 + 68 粒碎砾 + 34 颗熔金火星 + 22 团低空尘暴！
            for (var i = 0; i < 34; i++) {
              var host = i < 14 ? primary : allTargets[i % allTargets.length];
              var a = -Math.PI / 2 + R.range(-1.35, 1.35), sp = R.range(140, 390) * sK;
              bits.add({
                kind: B.CHUNK, x: host.x + R.range(-sealW * 0.7, sealW * 0.7), y: host.footY - R.range(2, 26) * sK,
                vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 1.25, drag: 0.35, bounce: 0.34,
                life: R.range(0.28, 0.42), a: R.range(0, TAU), va: R.range(-16, 16), s: R.range(2.4, 5.2) * sK,
                pts: stoneShape(R),
              });
            }
            for (var j = 0; j < 68; j++) {
              var gh = allTargets[j % allTargets.length];
              var a2 = -Math.PI / 2 + R.range(-1.25, 1.25), sp2 = R.range(100, 350) * sK;
              ps.spawn(P.GRIT, gh.x + R.range(-24, 24) * sK, gh.footY - 2, Math.cos(a2) * sp2, Math.sin(a2) * sp2, R.range(0.22, 0.4), R.pick([S[7], S[6], S[5], S[4]]), R.chance(0.45) ? 2 : 1);
            }
            for (var spI = 0; spI < 34; spI++) {
              var sph = allTargets[spI % allTargets.length];
              var a3 = -Math.PI / 2 + R.range(-1.35, 1.35), sp3 = R.range(130, 360) * sK;
              ps.spawn(P.SPARK, sph.x + R.range(-18, 18) * sK, sph.footY - 3, Math.cos(a3) * sp3, Math.sin(a3) * sp3, R.range(0.16, 0.34));
            }
            for (var k = 0; k < 22; k++) {
              var dh = allTargets[k % allTargets.length];
              var sd = R.sign();
              ps.spawn(P.SMOKE, dh.x + sd * R.range(4, 26) * sK, dh.footY - 2, sd * R.range(65, 220) * sK, -R.range(8, 36), R.range(0.24, 0.4), DUST, R.range(4.5, 7.8) * sK, 0, PF.BIG);
            }
          }
          if (!secDone && secSpikes.length && t >= T_SEC) {
            secDone = true;
            env.hit({
              shake: 0.16,
              amp: 3.6,
              targetIds: secs.map(function (u) { return u.id; }),
              skin: 'gold',
              damage: Math.round(295 + R.range(-18, 30)),
              badge: '震地岩刺',
            });
            for (var si = 0; si < secSpikes.length; si++) {
              var spk = secSpikes[si];
              lights.add(spk.u.x, spk.u.footY - 12, 44 * sK, G[3], 0.85, 0.22);
              for (var m = 0; m < 16; m++) {
                var am = -Math.PI / 2 + R.range(-1.15, 1.15), vm = R.range(90, 250) * sK;
                ps.spawn(m % 4 === 0 ? P.SPARK : P.GRIT, spk.u.x + R.range(-6, 6), spk.u.footY - 1, Math.cos(am) * vm, Math.sin(am) * vm, R.range(0.18, 0.34), R.pick([S[6], S[4]]), 2);
              }
            }
          }
          bits.update(dt);
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t < T_LAND) {
            var wk = clamp(t / T_LAND);
            band(p, sealCx, landY, (sealW * 1.15 - sealW * 0.25 * wk), 0.22, 3.2, 0.45 + 0.55 * wk, G);
          } else {
            var age = t - T_LAND, fade = 1 - smooth(0.22, 0.42, age);
            var cu = clamp(age / 0.08);
            for (var ti = 0; ti < targetCracks.length; ti++) {
              var tc = targetCracks[ti];
              for (var ci = 0; ci < tc.list.length; ci++) {
                var c = tc.list[ci], m = Math.max(2, Math.ceil(c.length * cu));
                for (var k = 1; k < m; k++) {
                  p.line(tc.u.x + c[k - 1][0], tc.u.footY + c[k - 1][1] + 1, tc.u.x + c[k][0], tc.u.footY + c[k][1] + 1, S[0], fade);
                  p.line(tc.u.x + c[k - 1][0], tc.u.footY + c[k - 1][1], tc.u.x + c[k][0], tc.u.footY + c[k][1], age < 0.14 ? G[4] : G[2], fade);
                  if (k % 3 === 0) p.glow(tc.u.x + c[k][0], tc.u.footY + c[k][1], 8 * sK, G[2], 0.32 * fade);
                }
              }
            }
            var rk = age / 0.28;
            if (rk < 1) {
              band(p, sealCx, landY, (16 + sealW * 1.65 * ease.outCubic(rk)), 0.2, 6.2 * (1 - rk), 1 - rk, [S[3], G[2], G[4], WHITE], function (g) { return Math.sin(g) < 0; }, rk < 0.28);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.2) {
            var ok = 1 - smooth(0.12, 0.2, t);
            band(p, origin.x, origin.headY - 4, 22 * sK, 0.35, 2.6, ok, G);
            p.glow(origin.x, origin.headY - 4, 28 * sK, G[3], 0.5 * ok);
          }
          // 唯一宏伟覆阵三峰巨岳印自天穹重砸覆盖整片敌方阵地！
          if (t >= T_FALL && t < T_LAND + 0.19) {
            var fu = clamp((t - T_FALL) / (T_LAND - T_FALL));
            var yCur = startY + (landY - startY) * (fu * fu);
            var aSeal = t < T_LAND ? smooth(0, 0.16, fu) : 1 - clamp((t - T_LAND) / 0.19);
            var hero = t >= T_LAND && t < T_LAND + 0.042;
            if (t < T_LAND) {
              for (var l = -2; l <= 2; l++) {
                p.beam(sealCx + l * sealW * 0.36, yCur - sealH, sealCx + l * sealW * 0.36, yCur - sealH - 26 * fu, 2.5, G[3], 0.65);
              }
            }
            drawMountainSeal(p, sealCx, yCur, sealW, sealH, S, G, aSeal, hero);
            p.glow(sealCx, yCur - sealH * 0.42, sealW * 1.3, G[2], 0.38 * aSeal);
          }
          if (t >= T_LAND) {
            var age = t - T_LAND, rk = age / 0.28;
            if (rk < 1) {
              band(p, sealCx, landY, (16 + sealW * 1.65 * ease.outCubic(rk)), 0.2, 6.2 * (1 - rk), 1 - rk, [S[3], G[2], G[4], WHITE], function (g) { return Math.sin(g) >= 0; }, rk < 0.28);
            }
            if (age < 0.15) {
              flare(p, primary.x, primary.y, 34 * sK * (1 - age / 0.15), 1 - age / 0.15, G);
              p.ring(primary.x, primary.y, (8 + 30 * ease.outCubic(age / 0.15)) * sK, 3.2 * (1 - age / 0.15), WHITE, 1 - age / 0.15);
            }
          }
          // 每个次要目标脚下独立破土冲天刻面岩刺柱
          if (t >= T_SEC) {
            var suAge = t - T_SEC, g = ease.outBack(clamp(suAge / 0.07), 2.2), fadeS = 1 - smooth(0.22, 0.35, suAge);
            for (var si = 0; si < secSpikes.length; si++) {
              var spk = secSpikes[si];
              if (fadeS <= 0) continue;
              drawSpike(p, spk.u.x, spk.u.footY, spk.h * g, spk.w, spk.lean * g, spk.look, S, { a: fadeS, white: suAge < 0.036 });
              if (suAge < 0.16) sparkle(p, spk.u.x + spk.lean, spk.u.footY - spk.h * g, 9 * sK * (1 - suAge / 0.16), WHITE, G[3], 0.65);
            }
          }
          for (var bi = 0; bi < bits.list.length; bi++) {
            var b = bits.list[bi];
            drawRock(p, b.x, b.y, b.s, b.a, b.pts, S, Math.min(1, b.life / 0.16));
          }
          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
