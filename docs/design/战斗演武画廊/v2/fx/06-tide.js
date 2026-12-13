/**
 * 06 · 潮汐 (ability.tide) · 玄水群攻 · 纵贯整片敌方战线的滔天海啸水墙推涌拍岸 + 次目标独立水花喷泉 · 0.60s
 *
 * 完整适配真实战场 2D 敌阵纵深（3v3 竖排 / 5v5 双列 / 1v1 单挑 / 竖屏全屏）：
 * - 全敌阵群体主体：
 *   施法者阵前裂开海眼，拔起一整面「纵向从最高敌人头顶一直铺到最低敌人脚底」的滔天沧澜海啸巨浪墙！
 *   前端翻卷雪白管状泡沫浪唇 + 碧青透光浪腹 + 纵贯全线的白色碎沫峰脊，自左向右（或自右向左）排山倒海横扫碾压整片敌方阵地！
 *   轰然拍碎在敌阵时，主目标 primaryTarget 炸出最霸气的冲天白沫主水柱，全场洒落 90+ 物理水珠、翻滚白沫团与海雾！
 * - 每个 secondaryTarget 独立受击小特效：巨浪拍过瞬间，每个次要目标脚下各自冲起螺旋水花喷泉柱、扩散水纹涟漪与碎沫！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var WaterDrops = FX.WaterDrops, WaterRipples = FX.WaterRipples, WaterMist = FX.WaterMist, waterBillow = FX.waterBillow;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band, clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease;
  var noise2 = FX.noise2, TAU = FX.TAU, WHITE = FX.WHITE;

  // 绘制一整面纵贯整条敌方战线的立面滔天海啸水墙（逐精细物理像素渲染，前端卷白沫唇 + 透光碧青浪腹 + 深海拖尾）
  function drawTidalWall(p, frontX, topY, botY, dir, thick, curl, alpha, C, t, seed) {
    if (thick < 3 || alpha <= 0.02) return;
    var rs = p.resScale || 1, invRs = 1 / rs;
    var y0 = Math.max(0, Math.floor(topY * rs));
    var y1 = Math.min(p.h - 1, Math.ceil(botY * rs));
    var spanH = Math.max(1, botY - topY);
    var pw = p.w, Cbuf = p.C;
    var nextFoamY = topY + 6;
    var foamIdx = 0;

    for (var sy = y0; sy <= y1; sy++) {
      var ly = (sy + 0.5) * invRs;
      var v = (ly - topY) / spanH; // 0(顶) ~ 1(底)
      if (v < 0 || v > 1) continue;
      // 浪前沿随高度轻微弯曲鼓出 + 高频翻腾浪齿（像真实滔天海啸推墙！）
      var edgeArch = Math.sin(v * Math.PI);
      var edgeFade = Math.min(1, edgeArch * 2.6);
      if (edgeFade <= 0.05) continue;
      var jag = noise2(ly * 0.1, t * 14, seed) * 8.5 + noise2(ly * 0.24, t * 22, seed + 7) * 4;
      var leadX = frontX + dir * (edgeArch * 22 * (0.4 + 0.6 * curl) + jag);
      var rowThick = thick * (0.38 + 0.78 * edgeArch);
      var tailX = leadX - dir * rowThick;
      var xMin = Math.max(0, Math.floor(Math.min(leadX, tailX) * rs));
      var xMax = Math.min(pw - 1, Math.ceil(Math.max(leadX, tailX) * rs));
      var rowOff = sy * pw;

      for (var sx = xMin; sx <= xMax; sx++) {
        var lx = (sx + 0.5) * invRs;
        // u: 0=最前沿雪白卷唇, 1=后方深海拖尾
        var u = ((leadX - lx) * dir) / Math.max(1, rowThick);
        if (u < 0 || u > 1) continue;
        // 后缘丝状水帘撕裂
        if (u > 0.68) {
          var tailN = noise2(lx * 0.22 - dir * t * 16, ly * 0.22, seed + 13);
          if (tailN < (u - 0.68) * 2.8 - 0.1) continue;
        }
        var col;
        if (u < 0.1) {
          col = WHITE;
        } else if (u < 0.22) {
          var foamN = noise2(lx * 0.35, ly * 0.25 + t * 20, seed + 3);
          col = foamN > -0.15 ? WHITE : C[6];
        } else if (u < 0.44) {
          // 透光碧青浪腹 + 卷浪白色水筋
          var streak = noise2(lx * 0.16 - dir * t * 12, ly * 0.32, seed + 9);
          col = streak > 0.45 ? C[6] : streak > -0.1 ? C[5] : C[4];
        } else if (u < 0.72) {
          col = noise2(lx * 0.14 - dir * t * 10, ly * 0.28, seed + 19) > 0.38 ? C[4] : C[3];
        } else {
          col = C[2];
        }
        if (alpha >= 0.92 && edgeFade >= 0.95) {
          Cbuf[rowOff + sx] = col;
        } else {
          p.put(sx, sy, col, alpha * edgeFade);
        }
      }

      // 前沿翻卷泡沫白浪球（每隔 14 逻辑 px 点缀立体泡沫滚浪）
      if (ly >= nextFoamY && edgeArch > 0.2) {
        nextFoamY = ly + 14;
        var br = (2.8 + 3.2 * edgeArch * curl);
        p.circle(leadX - dir * 1.5, ly, br, C[5], alpha * 0.9);
        p.circle(leadX + dir * 1.2, ly - 0.5, br * 0.72, WHITE, alpha);
        if ((foamIdx++ & 1) === 0) p.glow(leadX, ly, br * 4.2 + 8, C[5], 0.32 * alpha);
      }
    }
  }

  FX.register({
    id: 'ability.tide',
    hotkey: '6',
    name: '潮汐',
    subtitle: '玄水群攻 · 吞天海啸水墙全阵横扫',
    element: 'water',
    elementLabel: '玄水',
    targetMode: 'allEnemies',
    glyph: '潮',
    accent: '#45a9e3',
    tags: ['纵贯全阵海啸墙', '百粒水珠涟漪', '次目标涌浪喷泉'],
    desc: '阵前掀起纵贯整条敌方战线的滔天海啸巨浪墙推涌碾压全阵，在主目标炸裂巨柱，次要目标冲起独立喷泉。',
    duration: 0.6,
    create: function (env) {
      var C = fit(FX.PAL.water, 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var secs = env.secondaryTargets || [];
      var allTargets = env.targets.length ? env.targets : [primary];
      var tb = env.targetBounds;
      var dir = env.dir;
      var sK = env.isPortrait ? 0.86 : 1.1;

      // 海啸水墙的起止横坐标与覆盖全阵的纵向边界！
      var startX = origin.frontX + dir * 8 * sK;
      var crashX = tb.cx + dir * (tb.halfW * 0.35);
      var endX = tb.cx + dir * (tb.halfW + 32 * sK);
      var wallTop = Math.max(4, tb.headY - 20 * sK);
      var wallBot = Math.min(env.h - 4, tb.footY + 10 * sK);
      var wallThick = Math.max(54 * sK, tb.spanW * 1.05);

      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[6], C[5], C[3]] });
      var drops = new WaterDrops({ sy: 0.22, g: 980, onLand: function (d) { rings.add(d.x, d.z, 0.8, 5 + d.s * 2.2, 0.2, { n: 1, k: 0.95, hot: 0.05 }); } });
      var rings = new WaterRipples({ sy: 0.22 });
      var mist = new WaterMist();
      var lights = new Lights();
      var puffs = [];

      var T_CRASH = 0.21, T_SEC = 0.265;
      var t = 0, castSent = false, crashed = false, secDone = false;

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + drops.list.length + puffs.length + mist.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          // 巨浪水墙推进时沿整面浪壁抛洒飞沫水花
          if (t > 0.03 && t < T_CRASH + 0.08) {
            var u = clamp(t / T_CRASH);
            var curX = startX + (crashX - startX) * ease.inOutQuad(u);
            for (var sp0 = 0; sp0 < 2; sp0++) {
              if (!R.chance(0.8)) continue;
              var fy = R.range(wallTop + 10, wallBot - 10);
              ps.spawn(P.FLAKE, curX + R.range(-8, 8), fy, dir * R.range(30, 120), -R.range(15, 65), R.range(0.18, 0.34), R.chance(0.55) ? WHITE : C[6], R.range(0.9, 1.8));
            }
          }
          // 滔天海啸水墙正面轰碎整个敌阵 + 主目标核心冲天大水柱！
          if (!crashed && t >= T_CRASH) {
            crashed = true;
            env.hit({
              stop: 0.036,
              shake: 0.26,
              amp: 5.8,
              targetIds: [primary.id],
              skin: 'ice',
              damage: Math.round(385 + R.range(-20, 40)),
              crit: true,
              badge: '沧澜海啸',
            });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.4, C[5], 0.85, 0.3);
            lights.add(primary.x, primary.y, 44 * sK, WHITE, 0.95, 0.1);
            rings.add(primary.x, primary.footY / 0.22, 6, 48 * sK, 0.32, { n: 3, gap: 4, k: 1.2, hot: 0.1 });
            // 沿整面敌方战线炸开 74 颗物理飞溅水珠 + 38 团雪白浪沫 + 16 团扩散海雾 + 26 颗水星芒！
            for (var i = 0; i < 74; i++) {
              var host = i < 30 ? primary : allTargets[i % allTargets.length];
              var a = -Math.PI / 2 + R.range(-1.35, 1.35), v = R.range(85, 295) * sK;
              drops.add({
                x: host.x + R.range(-16, 16) * sK, z: host.footY / 0.22, h: R.range(2, 22) * sK,
                vx: Math.cos(a) * v + dir * 55, vz: R.range(-24, 24), vh: Math.abs(Math.sin(a)) * v * 1.2 + 55,
                s: R.chance(0.26) ? 3 : R.chance(0.46) ? 2 : 1, life: 0.34,
              });
            }
            for (var j = 0; j < 38; j++) {
              var yP = R.range(wallTop + 8, wallBot - 6);
              puffs.push({
                x: tb.cx + R.range(-tb.halfW, tb.halfW), y: yP,
                vx: dir * R.range(30, 155) * sK + R.range(-50, 50), vy: -R.range(35, 150) * sK,
                r: R.range(2.6, 5.8) * sK, life: R.range(0.18, 0.34), max: 0.34,
              });
            }
            for (var m = 0; m < 16; m++) {
              var hm = allTargets[m % allTargets.length];
              mist.add(hm.x + R.range(-18, 20) * sK, hm.footY - R.range(4, 26) * sK, dir * R.range(15, 85) * sK, -R.range(10, 42) * sK, 4, R.range(11, 18) * sK, R.range(0.24, 0.36), R.chance(0.5) ? C[6] : WHITE, 0.34);
            }
            for (var s = 0; s < 26; s++) {
              var sh = allTargets[s % allTargets.length];
              ps.spawn(P.STAR, sh.x + R.range(-26, 26) * sK, sh.y + R.range(-22, 22) * sK, R.range(-45, 45), -R.range(20, 75), R.range(0.16, 0.32), R.pick([WHITE, C[6]]), R.range(0.9, 2.2));
            }
          }
          // 每个次要目标独立受击小特效：涌浪喷泉柱 + 脚下扩散水纹 + 碎沫溅射
          if (!secDone && secs.length && t >= T_SEC) {
            secDone = true;
            env.hit({
              shake: 0.14,
              amp: 3.0,
              targetIds: secs.map(function (u) { return u.id; }),
              skin: 'ice',
              damage: Math.round(235 + R.range(-15, 25)),
              badge: '潮涌波及',
            });
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              lights.add(su.x, su.y, 42 * sK, C[5], 0.82, 0.22);
              rings.add(su.x, su.footY / 0.22, 4, 24 * sK, 0.28, { n: 2, gap: 3, k: 1.05, hot: 0.08 });
              for (var k = 0; k < 14; k++) {
                var ak = -Math.PI / 2 + R.range(-1.1, 1.1), vk = R.range(70, 210) * sK;
                drops.add({ x: su.x + R.range(-6, 6), z: su.footY / 0.22, h: R.range(2, 8), vx: Math.cos(ak) * vk, vz: R.range(-14, 14), vh: Math.abs(Math.sin(ak)) * vk * 1.2, s: R.chance(0.35) ? 2 : 1, life: 0.28 });
              }
              for (var p2 = 0; p2 < 8; p2++) {
                puffs.push({ x: su.x + R.range(-7, 7), y: su.footY - R.range(2, 12), vx: R.range(-40, 40), vy: -R.range(45, 130) * sK, r: R.range(2.2, 4.0) * sK, life: R.range(0.16, 0.26), max: 0.26 });
              }
            }
          }
          for (var pi = puffs.length - 1; pi >= 0; pi--) {
            var pf = puffs[pi];
            if ((pf.life -= dt) <= 0) { puffs.splice(pi, 1); continue; }
            pf.vx -= pf.vx * 2.8 * dt; pf.vy += 290 * dt;
            pf.x += pf.vx * dt; pf.y += pf.vy * dt;
          }
          drops.update(dt);
          rings.update(dt);
          mist.update(dt);
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.28) {
            var ek = smooth(0, 0.045, t) * (1 - smooth(0.16, 0.28, t));
            band(p, origin.frontX, origin.footY, (14 + 14 * ek) * sK, 0.24, 3.8 * ek, ek, C, function (g) { return Math.sin(g) < 0; }, t < 0.07);
            p.glow(origin.frontX, origin.y, 34 * sK, C[4], 0.45 * ek);
          }
          rings.draw(p, C, -1);
          drops.draw(p, C, 'back');
        },
        draw: function (p) {
          if (t < 0.28) {
            var ek = smooth(0, 0.045, t) * (1 - smooth(0.16, 0.28, t));
            band(p, origin.frontX, origin.footY, (14 + 14 * ek) * sK, 0.24, 3.8 * ek, ek, C, function (g) { return Math.sin(g) >= 0; }, t < 0.07);
          }
          // 唯一宏大主体：纵贯整片敌方战线的滔天海啸巨浪墙排山倒海碾过所有敌方单位！
          if (t < 0.45) {
            var u = clamp(t / T_CRASH);
            var frontX;
            if (t <= T_CRASH) {
              frontX = startX + (crashX - startX) * ease.inOutQuad(u);
            } else {
              frontX = crashX + (endX - crashX) * ease.outCubic(clamp((t - T_CRASH) / 0.24));
            }
            var curl = clamp((u - 0.2) / 0.8);
            var fade = t > T_CRASH ? 1 - smooth(T_CRASH + 0.04, 0.45, t) : smooth(0, 0.07, u);
            var curThick = wallThick * (0.55 + 0.55 * u) * (t > T_CRASH ? (1 - 0.35 * clamp((t - T_CRASH) / 0.24)) : 1);
            drawTidalWall(p, frontX, wallTop, wallBot, dir, curThick, curl, fade, C, t, env.seed);
          }
          // 主目标核心冲天白沫大水柱英雄帧
          if (t >= T_CRASH && t < T_CRASH + 0.16) {
            var ck = (t - T_CRASH) / 0.16;
            var colH = 62 * sK * ease.outExpo(clamp(ck / 0.34));
            p.beam(primary.x, primary.footY, primary.x, primary.footY - colH, (13 * (1 - ck) + 2) * sK, function (u, v) { return v < 0.48 ? WHITE : C[5]; }, 1 - ck);
            if (ck < 0.4) flare(p, primary.x, primary.y - 4, 32 * sK * (1 - ck / 0.4), 1 - ck / 0.4, C);
          }
          // 每个次要目标独立水花喷泉小柱
          if (t >= T_SEC && t < T_SEC + 0.22) {
            var sk = (t - T_SEC) / 0.22;
            for (var si = 0; si < secs.length; si++) {
              var su = secs[si];
              var sh = 34 * sK * Math.sin(Math.min(1, sk) * Math.PI);
              p.beam(su.x, su.footY, su.x, su.footY - sh, (6.0 * (1 - sk) + 1) * sK, function (u, v) { return v < 0.45 ? WHITE : C[5]; }, 1 - sk);
              sparkle(p, su.x, su.footY - sh, 5.5 * sK * (1 - sk), WHITE, C[6], 0.65 * (1 - sk));
            }
          }
          for (var pi = 0; pi < puffs.length; pi++) {
            var pf = puffs[pi], k = pf.life / pf.max;
            waterBillow(p, pf.x, pf.y, pf.r * (0.4 + 0.6 * k), C, Math.min(1, k * 2));
          }
          rings.draw(p, C, 1);
          drops.draw(p, C, 'front');
          mist.draw(p, C[5]);
          ps.draw(p);
          lights.draw(p);
        },
      };
    },
  });
})(window);
