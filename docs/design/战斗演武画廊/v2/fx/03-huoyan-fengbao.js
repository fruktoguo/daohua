/**
 * 03 · 火焰风暴 (ability.huoyan-fengbao) · 烈火群攻 · 贯穿全敌阵纵深的吞天火焰龙卷风暴 + 次目标独立燃魂印 · 0.60s
 *
 * 完整适配真实战场 2D 敌方阵地（含 3v3 竖排大纵深 / 5v5 双列 / 1v1 单体 / 竖屏全屏）：
 * - 群体主体：起点喷射赤炎火线直击 primaryTarget 点燃全场，瞬息在整片敌方阵地拔起一座
 *   「从最下方敌人脚底（tb.footY）直冲穿破最上方敌人头顶（tb.headY）」、宽幅包覆全体敌人的巨型 3D 吞天火焰大风暴！
 *   配 44 颗贯穿全高的 3D 前后公转拉丝火星龙、20 舌底部漫地火海大环、中上层翻卷火环与百粒火花黑烟；
 * - 主目标焦点：primaryTarget 身上引爆最炽白刺目的核燃炎芯与白热星闪；
 * - 每个 secondaryTarget 独立小特效：在滔天火风暴裹挟下，各自再独立绽放旋转五芒「燃魂」炽印 + 脚下爆燃火环 + 专属迸射火花！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, PF = FX.PF, Rng = FX.Rng;
  var fit = FX.fit, flameTongue = FX.flameTongue, floorLight = FX.floorLight, flare = FX.flare, band = FX.band;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, noise = FX.noise, pnoise = FX.pnoise;
  var TAU = FX.TAU, WHITE = FX.WHITE, mix = FX.mix;

  // 螺旋涡流使用 1024 点正弦查表。
  var SIN_MASK = 1023, SIN_SCALE = 1024 / TAU, SIN_LUT = new Float32Array(1024);
  for (var _si = 0; _si < 1024; _si++) SIN_LUT[_si] = 0.5 + 0.5 * Math.sin((_si / 1024) * TAU);

  function drawStarSigil(p, cx, cy, r, rot, c, edge, alpha) {
    if (alpha <= 0) return;
    var start = rot - Math.PI / 2;
    var x0 = cx + Math.cos(start) * r, y0 = cy + Math.sin(start) * r;
    var x = x0, y = y0;
    for (var i = 1; i <= 5; i++) {
      var a = start + (i * 2 % 5) * TAU / 5;
      var nx = i === 5 ? x0 : cx + Math.cos(a) * r, ny = i === 5 ? y0 : cy + Math.sin(a) * r;
      // 贴一层暗红边，火柱最亮处仍能辨认次目标的燃魂印。
      p.line(x, y + 1, nx, ny + 1, edge, alpha);
      p.line(x, y, nx, ny, c, alpha);
      x = nx;
      y = ny;
    }
  }

  function colX(sx, v, tt) {
    return sx + 6.5 * Math.sin(v * 5.2 - tt * 19) * (0.35 + 0.65 * v);
  }
  // 吞天火龙卷剖面：底部稳固包住最下方敌人、中段澎湃卷烧中排敌人、顶部大幅狂扩成遮天火穹包住最上方敌人！
  function colRad(stormHalfW, v, ek) {
    var profile = 0.66 + 0.16 * Math.sin(v * Math.PI) + 0.62 * Math.pow(v, 1.3);
    return stormHalfW * profile * (0.45 + 0.55 * ek);
  }

  // band 按 [0, 2π) 扫过一周，半环分界无需再算一次正弦。
  function backHalf(angle) { return angle > Math.PI; }
  function frontHalf(angle) { return angle <= Math.PI; }

  // 扫描线内核由所有施法实例共用，避免每次播放在热循环中切换闭包。
  function drawStormWall(p, t, ek, wall) {
    var S = wall.seed, HT = wall.height, footY = wall.footY, sK = wall.scale;
    var H = wall.palette, primary = wall.primary;
    var fl = 0.88 + 0.12 * noise(t * 14, S + 1);
    // 高度迅速顶天并保持覆压最上方敌人头顶，收尾时按宽度/透明度燃尽消散而非矮塌漏出上方敌人！
    var hGrow = ease.outExpo(clamp((t - 0.028) / 0.095));
    var hCur = HT * (0.28 + 0.72 * hGrow) * (0.72 + 0.28 * ek), yMax = Math.ceil(hCur * 1.06);
    var Cbuf = p.C, pw = p.w, ph = p.h;
    var rs = p.resScale, invRs = p.invRes;
    var syStart = Math.min(ph - 1, Math.floor(footY * rs - 0.5));
    var syEnd = Math.max(0, Math.ceil((footY - yMax) * rs));
    var stepY = syStart - syEnd + 1 > 170 ? 2 : 1;
    var pBoostW = 18 * sK, pBoostH = 26 * sK;
    var lastGlowY = 1e9;
    var th1K = 2.15 * 2.5 * SIN_SCALE;
    var th2K = 3.8 * 1.7 * SIN_SCALE;
    // 高纵深时相邻两条扫描线取共同中心；仅复制本次写入的火焰像素，保留引火线及其他特效。
    for (var sy = syStart; sy >= syEnd; sy -= stepY) {
      var paired = stepY === 2 && sy > syEnd;
      var ly = (paired ? sy : sy + 0.5) * invRs;
      var dy = ly - footY;
      var v = -dy / Math.max(1, hCur), vv = v > 1 ? 1 : v;
      var c = colX(wall.x, vv, t), r = colRad(wall.halfW, vv, ek);
      var invR = 1 / Math.max(1, r), sp = t * 24 + v * 6.4;
      var cut = clamp((v - 0.74) / 0.34);
      var lickL = 0.36 * Math.max(0, pnoise(-dy * 0.16 + t * 24, 18, S + 3));
      var lickR = 0.36 * Math.max(0, pnoise(-dy * 0.16 + t * 24 + 9, 18, S + 4));
      var rowOff = sy * pw;
      var x0 = Math.max(0, Math.ceil((c - r * (1 + lickL)) * rs - 0.5));
      var x1 = Math.min(pw - 1, Math.floor((c + r * (1 + lickR)) * rs - 0.5));
      var dyPrim = Math.abs(ly - primary.y);
      var pyBoost = dyPrim < pBoostH ? (1 - dyPrim / pBoostH) : 0;
      var rowTurb = pnoise(dy * 0.11 + t * 18, 24, S + 11) * 0.65;
      var turbShift = rowTurb * (0.4 + 0.6 * vv);
      var sp1Base = sp * 2.5 * SIN_SCALE;
      var sp2Base = (sp * 1.35 + vv * 2.8) * 1.7 * SIN_SCALE;
      var cutThresh = 0.32 + cut * 0.62;
      for (var ix = x0; ix <= x1; ix++) {
        var lx = (ix + 0.5) * invRs;
        var dx = (lx - c) * invR, adx = dx < 0 ? -dx : dx;
        var cdx = dx < -1 ? -1 : dx > 1 ? 1 : dx;
        var cdx2 = cdx * cdx;
        // 单向螺旋涡流，先裁去火舌外部，再算内部热度。
        var th = cdx * (1 + 0.22 * cdx2) + turbShift;
        var spiral1 = SIN_LUT[((th * th1K + sp1Base) | 0) & SIN_MASK];
        if (cut > 0 && spiral1 < cutThresh) continue;
        var spiral2 = SIN_LUT[((th * th2K + sp2Base) | 0) & SIN_MASK];
        var streak = spiral1 * spiral1 * 0.72 + spiral2 * spiral2 * 0.28;
        if (adx > 0.78 && streak < 0.26 + (adx - 0.78) * 0.7) continue;
        var primBoost = 0;
        if (pyBoost > 0) {
          var dPrim = Math.abs(lx - primary.x);
          if (dPrim < pBoostW) primBoost = pyBoost * (1 - dPrim / pBoostW) * 0.32;
        }
        var depth = 1 - 0.5 * cdx2 - 0.125 * cdx2 * cdx2;
        var heat = (0.20 + 0.34 * depth + 0.54 * streak - 0.14 * vv - 0.24 * cut + primBoost) * fl;
        if (adx > 1) heat = 0.36 - (adx - 1) * 1.45;
        var col = heat > 0.94 ? H[0] : heat > 0.8 ? H[1] : heat > 0.66 ? H[2] : heat > 0.52 ? H[3]
          : heat > 0.38 ? H[4] : heat > 0.26 ? H[5] : heat > 0.16 ? H[6] : H[7];
        Cbuf[rowOff + ix] = col;
        if (paired) Cbuf[rowOff + ix - pw] = col;
      }
      if (lastGlowY - ly >= 24 && v <= 1) {
        lastGlowY = ly;
        p.glow(c, ly, Math.min(r + 6, wall.columnGlow), wall.glow, 0.18 * fl * ek);
      }
    }
  }

  FX.register({
    id: 'ability.huoyan-fengbao',
    hotkey: '3',
    name: '火焰风暴',
    subtitle: '烈火群攻 · 纵贯全阵吞天火风暴',
    element: 'fire',
    elementLabel: '烈火',
    targetMode: 'allEnemies',
    glyph: '炎',
    accent: '#ff7b47',
    tags: ['纵贯全阵火龙卷', '44道3D炎环龙', '次目标燃魂炽印'],
    desc: '引火点燃主目标，瞬间拔起纵横贯通整片敌方阵地的吞天火焰龙卷风暴，每个次要目标独立炸开燃魂五芒印。',
    duration: 0.6,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 9);
      var H = F.slice().reverse();
      var R = new Rng(env.seed), S = env.seed;
      var origin = env.origin;
      var primary = env.primaryTarget;
      var secs = env.secondaryTargets || [];
      var allTargets = env.targets.length ? env.targets : [primary];
      var tb = env.targetBounds;
      var sK = env.isPortrait ? 0.88 : 1.08;

      // 纵横双向完全覆压整片敌方阵地：底部起于最下方敌人脚底，顶部冲破最上方敌人头顶之上！
      var sx = tb.cx;
      var footY = Math.min(env.h - 4, tb.footY + 6);
      var topTargetY = Math.max(4, tb.headY - 28);
      var HT = Math.max(94 * sK, footY - topTargetY);
      var stormHalfW = Math.min(env.w * 0.42, Math.max(32 * sK, tb.halfW + 18 * sK));
      var GLOW = mix(mix(H[3], H[4], 0.5), WHITE, 0.22);
      var EMB = [H[0], H[1], H[3], H[5]];
      var ringPalette = [H[6], H[4], H[2], WHITE];
      // 宽阵的三盏径向光还会沿纵轴相叠，按高度限幅，保留命中点白热高光。
      var glowRadius = Math.min(stormHalfW * 1.25 + 6, HT * 0.4, 60 * sK);
      var wall = {
        seed: S, x: sx, footY: footY, height: HT, halfW: stormHalfW,
        scale: sK, palette: H, primary: primary, glow: GLOW, columnGlow: Math.min(glowRadius, 34 * sK),
      };

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [H[0], H[1], H[3], H[5]] });
      var lights = new Lights();

      // 44 颗纵贯整座吞天火龙卷 3D 前后公转的长拉丝烈焰火蛇
      var orbiters = [];
      for (var oi = 0; oi < 44; oi++) {
        orbiters.push({
          v0: R.range(0.02, 0.94), rise: R.range(0.28, 0.68),
          a: R.range(0, TAU), w: R.range(10, 19) * (oi % 4 === 0 ? -1 : 1),
          out: R.range(-4, 14) * sK,
        });
      }

      var t = 0, castSent = false, hitMain = false, hitSecs = false;

      function envK(tt) {
        return ease.outExpo(clamp((tt - 0.028) / 0.092)) * (1 - smooth(0.41, 0.58, tt));
      }
      function N(rate, seed, off) { return noise(t * rate + (off || 0), seed || 0); }

      // 前后半环共用同一组逻辑坐标，不能误用火柱最后一个像素的横坐标。
      function drawTargetRings(p, keep, ek) {
        for (var i = 0; i < allTargets.length; i++) {
          var radius = stormHalfW * (0.95 + 0.14 * (i / allTargets.length)) * ek;
          band(p, sx, allTargets[i].footY, radius, 0.2, 4.2 * ek, 0.85 * ek, ringPalette, keep, t < 0.13);
        }
      }

      function drawFootRing(p, front, ek) {
        if (ek <= 0.06) return;
        var count = 20;
        for (var i = 0; i < count; i++) {
          var a = (i / count) * TAU + t * 14, z = Math.sin(a);
          if ((z >= 0) !== front) continue;
          var n = (S * 3 + i) * 19;
          var radX = (stormHalfW * 1.02 + 3 * N(6, n)) * ek;
          var radY = Math.min(18 * sK, stormHalfW * 0.25) * ek;
          var x = sx + Math.cos(a) * radX, y = footY + z * radY;
          var h = (10 + 9 * (0.5 + 0.5 * N(9, n + 1))) * ek;
          flameTongue(p, x, y, h, 2.4 * sK, z * 4.5, N, n, H, front ? FX.FLAME_LAYERS : FX.FLAME_BACK_LAYERS);
        }
      }

      function drawOrbitEmbers(p, front, ek) {
        if (ek <= 0.08) return;
        for (var i = 0; i < orbiters.length; i++) {
          var q = orbiters[i];
          var v = (q.v0 + q.rise * t) % 1.04;
          var a = q.a + q.w * t, z = Math.sin(a);
          if ((z >= 0) !== front) continue;
          var unitV = Math.min(1, v), cosA = Math.cos(a);
          var rr = colRad(stormHalfW, unitV, ek) + q.out;
          var ry = Math.min(18 * sK, rr * 0.22);
          var x = colX(sx, unitV, t) + cosA * rr;
          var y = footY - v * HT * ek + z * ry;
          var vx = -z * rr * q.w, vy = cosA * ry * q.w;
          var sp = Math.hypot(vx, vy) || 1, L = Math.min(11, 3 + sp * 0.022);
          p.line(x - (vx / sp) * L, y - (vy / sp) * L, x, y, front ? EMB[0] : EMB[2]);
          if (i % 3 === 0) p.glow(x, y, front ? 5 : 3, EMB[1], (front ? 0.38 : 0.14) * ek);
        }
      }

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + orbiters.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          var ek = envK(t);
          if (!hitMain && t >= 0.095) {
            hitMain = true;
            env.hit({
              stop: 0.036,
              shake: 0.26,
              amp: 5.8,
              targetIds: [primary.id],
              skin: 'burn',
              damage: Math.round(410 + R.range(-20, 45)),
              crit: true,
              badge: '吞天火风暴',
            });
            // 沿整列敌阵上中下铺开三盏高能暖光，照亮整片战场
            lights.add(sx, footY - HT * 0.2, glowRadius, H[3], 0.42, 0.34);
            lights.add(sx, footY - HT * 0.55, glowRadius, H[3], 0.46, 0.34);
            lights.add(sx, footY - HT * 0.85, glowRadius, H[3], 0.38, 0.32);
            lights.add(primary.x, primary.y, 44 * sK, WHITE, 0.8, 0.1);
            // 贯穿整个敌阵纵横范围喷涌 84 颗弹跳火星 + 36 颗灼热余烬
            for (var i = 0; i < 84; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 350) * sK;
              var ex = sx + R.range(-stormHalfW, stormHalfW);
              var ey = footY - R.range(6, HT * 0.94);
              ps.spawn(P.SPARK, ex, ey, Math.cos(a) * sp, Math.sin(a) * sp - 65, R.range(0.16, 0.38));
            }
            for (var e = 0; e < 36; e++) {
              ps.spawn(P.EMBER, sx + R.range(-stormHalfW * 1.15, stormHalfW * 1.15), footY - R.range(6, HT * 0.96), R.range(-75, 75), -R.range(45, 130), R.range(0.22, 0.42), H[2], R.range(1.2, 2.2));
            }
          }
          if (!hitSecs && secs.length && t >= 0.165) {
            hitSecs = true;
            env.hit({
              shake: 0.16,
              amp: 3.6,
              targetIds: secs.map(function (u) { return u.id; }),
              skin: 'burn',
              damage: Math.round(285 + R.range(-18, 30)),
              badge: '燃魂+5',
            });
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              lights.add(su.x, su.y, 30 * sK, H[3], 0.46, 0.24);
              for (var k = 0; k < 18; k++) {
                var aa = R.range(0, TAU), sp2 = R.range(75, 240) * sK;
                ps.spawn(P.SPARK, su.x, su.y, Math.cos(aa) * sp2, Math.sin(aa) * sp2 - 45, R.range(0.14, 0.32));
              }
              for (var sf = 0; sf < 5; sf++) {
                ps.spawn(P.FIRE, su.x + R.range(-8, 8), su.y + R.range(-8, 6), R.range(-42, 42), -R.range(40, 95), R.range(0.14, 0.26), 0, R.range(2.8, 4.8) * sK, 0, PF.SMOKES);
              }
            }
          }
          if (ek > 0.24) {
            if (R.chance(125 * dt)) {
              var v = R.range(0.04, 0.98), side = R.sign(), sp = R.range(55, 165) * sK;
              var rad = colRad(stormHalfW, v, ek);
              ps.spawn(P.FIRE, colX(sx, v, t) + R.range(-rad, rad), footY - v * HT * ek, side * sp, -sp * 0.48, R.range(0.12, 0.26), 0, R.range(2.8, 5.2) * sK, 0, R.chance(0.45) ? PF.SMOKES : 0);
            }
            if (R.chance(58 * dt)) {
              ps.spawn(P.SMOKE, sx + R.range(-stormHalfW * 1.2, stormHalfW * 1.2), footY - HT * ek * R.range(0.7, 1.05), R.range(-50, 50), -R.range(28, 72), R.range(0.22, 0.36), 0, R.range(5, 8.5) * sK, 0, PF.BIG);
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          var ek = envK(t);
          if (ek > 0.04) {
            // 底部、中部与全部受击目标脚下同步展开烈焰旋风环带（让纵向排布的每个敌人都踩在风暴涡流中！）
            floorLight(p, sx, footY, (stormHalfW * 1.45) * ek, 15 * sK, GLOW, 0.6 * ek);
            drawTargetRings(p, backHalf, ek);
            drawOrbitEmbers(p, false, ek);
            drawFootRing(p, false, ek);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 起点引火流线直贯主目标引燃吞天风暴
          if (t < 0.14) {
            var lu = clamp(t / 0.085), lf = 1 - smooth(0.075, 0.14, t);
            var px = origin.frontX + (primary.x - origin.frontX) * ease.outQuad(lu);
            var py = origin.y + (primary.y - origin.y) * ease.outQuad(lu);
            p.beam(origin.frontX, origin.y, px, py, 5.5 * lf * sK, function (u, v) { return v < 0.45 ? WHITE : v < 0.76 ? H[2] : H[4]; }, lf);
            p.glowLine(origin.frontX, origin.y, px, py, 12 * sK, H[3], 0.55 * lf);
          }

          var ek = envK(t);
          if (ek > 0.05) {
            drawStormWall(p, t, ek, wall);

            // 前景旋风火环横扫每一位敌方单位身前！
            drawTargetRings(p, frontHalf, ek);

            // 主目标专属核燃白热聚焦爆炸（一目了然标出主目标暴击核心！）
            if (t >= 0.08 && t < 0.44) {
              var pk = 1 - smooth(0.24, 0.44, t);
              p.ring(primary.x, primary.y, (10 + 26 * ease.outCubic(clamp((t - 0.08) / 0.24))) * sK, Math.max(1.2, 3.8 * pk), t < 0.16 ? WHITE : H[1], pk);
              if (t < 0.24) flare(p, primary.x, primary.y, 32 * sK * (1 - (t - 0.08) / 0.16), 1 - (t - 0.08) / 0.16, F);
            }

            drawFootRing(p, true, ek);
            drawOrbitEmbers(p, true, ek);
          }

          // 每个次要目标独立波及小特效：风暴中各自独立绽放旋转五芒「燃魂」炽印 + 脚下爆环 + 十字星爆
          for (var si = 0; si < secs.length; si++) {
            var su = secs[si];
            if (t >= 0.165 && t < 0.58) {
              var ru = (t - 0.165) / 0.415;
              var rf = Math.sin(Math.PI * Math.min(1, ru * 1.15)) * (1 - ru * 0.22);
              band(p, su.x, su.footY, (9 + 19 * ease.outCubic(ru)) * sK, 0.22, 3.0 * (1 - ru), 1 - ru, ringPalette, null, ru < 0.22);
              drawStarSigil(p, su.x, su.y - 2, (14 + 4 * ease.outBack(clamp(ru / 0.22))) * sK, t * 5.6 + si, ru < 0.22 ? WHITE : H[1], H[8], clamp(rf * 1.45));
              if (ru < 0.34) flare(p, su.x, su.y, 22 * sK * (1 - ru / 0.34), 1 - ru / 0.34, F);
              p.glow(su.x, su.y, 22 * sK, H[3], 0.24 * (1 - ru));
            }
          }

          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
