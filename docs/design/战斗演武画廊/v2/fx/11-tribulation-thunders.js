/**
 * 11 · 金丹渡劫专属篇 · 五阶 0 冷却天雷技能 + 五大渡劫专属 Buff（双态：爆发 + 挂身常驻）
 * 严格对齐 jindan-breakthrough-design.md §5.1 & §9.2：
 *   一阶 乙木神雷 · 二阶 丙火劫雷 · 三阶 九霄天雷 · 四阶 都天神雷 · 五阶 寂灭黑雷
 *   渡劫 Buff：麻痹 · 业火 · 雷印 · 因果 · 归寂（时间冻结灰墨定格）
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, Bits = FX.Bits, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var fit = FX.fit, zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, crackleBolt = FX.crackleBolt;
  var band = FX.band, flare = FX.flare, sparkle = FX.sparkle, floorCrack = FX.floorCrack, scorchFloor = FX.scorchFloor;
  var unlight = FX.unlight, halo = FX.halo, drawBaguaArray = FX.drawBaguaArray, drawGlyphIcon = FX.drawGlyphIcon;
  var drawFlame = FX.drawFlame, drawPixelChain = FX.drawPixelChain;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, BLACK = FX.BLACK, hex = FX.hex;

  // =========================================================================
  // 1. 一阶 · 乙木神雷（银青电芒 · 单劈 + 麻痹）
  // =========================================================================
  FX.register({
    id: 'tribulation.yimu-shenlei',
    category: 'tribulation',
    casterIsEnemy: true,
    name: '一阶·乙木神雷',
    subtitle: '银青电芒 · 木系天劫单劈',
    element: 'wood',
    elementLabel: '乙木雷',
    targetMode: 'single',
    glyph: '木',
    accent: '#5be4a8',
    tags: ['银青天雷柱', '树杈电脉', '叠加麻痹'],
    desc: '一阶渡劫天雷：劫云聚银青木雷，一道笔直锐利的银青电柱携树杈支脉劈贯天灵，附加麻痹。',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#092622', '#105c4d', '#1ba37d', '#4ce0ad', '#a7f9db', '#e2fff4', '#ffffff'], 7);
      var R = new Rng(env.seed);
      var origin = env.origin, target = env.primaryTarget;
      var sK = env.isPortrait ? 0.88 : 1.1;
      var topY = Math.max(4, target.headY - 76 * sK);
      var tx = target.x, ty = target.y, footY = target.footY;

      var mainBolt = zigzag(R, tx + R.range(-4, 4), topY, tx, footY - 2, 0.2, 0.36);
      var branchL = zigzag(R, tx - 3, (topY + ty) * 0.5, tx - 26 * sK, ty + 10, 0.32, 0.45);
      var branchR = zigzag(R, tx + 3, (topY + ty) * 0.55, tx + 26 * sK, ty + 6, 0.32, 0.45);
      var cracks = [floorCrack(R, -1, 26 * sK), floorCrack(R, 1, 28 * sK)];

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, C[5], C[4], C[3]] });
      var lights = new Lights();
      var T_HIT = 0.11, t = 0, castSent = false, hitSent = false;

      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'cast', casterId: origin.id }); }
          if (!hitSent && t >= T_HIT) {
            hitSent = true;
            env.hit({ stop: 0.032, shake: 0.2, amp: 4.8, targetIds: [target.id], skin: 'lightning', damage: Math.round(320 + R.range(-18, 30)), badge: '乙木神雷·麻痹+1' });
            lights.add(tx, ty, 68 * sK, C[3], 0.95, 0.26);
            lights.add(tx, ty, 30 * sK, WHITE, 1.0, 0.08);
            for (var i = 0; i < 62; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 340) * sK;
              ps.spawn(P.SPARK, tx + R.range(-6, 6), ty + R.range(-16, 10), Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.36));
            }
            for (var s = 0; s < 16; s++) {
              ps.spawn(P.STAR, tx + R.range(-24, 24) * sK, ty + R.range(-24, 16) * sK, R.range(-30, 30), -R.range(15, 55), R.range(0.16, 0.34), R.pick([WHITE, C[5], C[4]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.07, t) * (1 - smooth(0.32, 0.54, t));
          if (ck > 0.02) {
            p.disc(tx, topY + 6, 26 * sK, C[0], 0.72 * ck);
            p.disc(tx - 16 * sK, topY + 8, 17 * sK, C[1], 0.55 * ck);
            p.disc(tx + 16 * sK, topY + 8, 17 * sK, C[1], 0.55 * ck);
            p.glow(tx, topY + 8, 36 * sK, C[3], 0.42 * ck);
          }
          if (t >= T_HIT) {
            var age = t - T_HIT, u = clamp(age / 0.34), fade = 1 - smooth(0.24, 0.44, age);
            band(p, tx, footY, (8 + 38 * ease.outCubic(u)) * sK, 0.22, 4.5 * (1 - u), 1 - u, [C[1], C[3], C[5], WHITE], function (g) { return Math.sin(g) < 0; }, u < 0.22);
            for (var ci = 0; ci < cracks.length; ci++) {
              var cr = cracks[ci];
              for (var k = 1; k < cr.length; k++) p.line(tx + cr[k - 1][0], footY + cr[k - 1][1], tx + cr[k][0], footY + cr[k][1], age < 0.14 ? WHITE : C[4], fade);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < T_HIT + 0.04) {
            var lu = clamp(t / T_HIT);
            p.beam(origin.frontX, origin.y, tx, topY + 6, 2.4 * (1 - lu * 0.5) * sK, C[4], 0.75 * (1 - lu * 0.4));
            band(p, tx, footY, (28 - 10 * lu) * sK, 0.22, 2.2, 0.4 + 0.6 * lu, C);
          }
          if (t >= T_HIT && t < 0.46) {
            var age = t - T_HIT, fk = 1 - age / 0.35;
            if (age < 0.13) {
              var bk = 1 - age / 0.13;
              p.beam(tx, topY, tx, footY, (9.5 * bk + 1.5) * sK, function (u, v) { return v < 0.5 ? WHITE : C[4]; }, bk);
              p.glowLine(tx, topY, tx, footY, 18 * sK, C[3], 0.65 * bk);
            }
            strokeBolt(p, mainBolt, (3.2 * fk + 0.7) * sK, C, fk);
            crackleBolt(p, branchL, fk * 0.9, C, 0.35);
            crackleBolt(p, branchR, fk * 0.9, C, 0.35);
            band(p, tx, footY, (8 + 38 * ease.outCubic(clamp(age / 0.34))) * sK, 0.22, 4.5 * fk, fk, [C[1], C[3], C[5], WHITE], function (g) { return Math.sin(g) >= 0; }, age < 0.07);
            if (age < 0.14) flare(p, tx, ty, 30 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 2. 二阶 · 丙火劫雷（炽红劫火柱 + 业火余焰）
  // =========================================================================
  FX.register({
    id: 'tribulation.binghuo-jielei',
    category: 'tribulation',
    casterIsEnemy: true,
    name: '二阶·丙火劫雷',
    subtitle: '炽红劫火 · 炎雷贯顶燃业火',
    element: 'fire',
    elementLabel: '丙火雷',
    targetMode: 'single',
    glyph: '火',
    accent: '#ff4d2e',
    tags: ['炽红劫雷柱', '赤莲炎爆', '叠加业火'],
    desc: '二阶渡劫天雷：赤金芯血绯外焰的丙火劫雷轰然贯顶，炸出赤红火焰莲环与噬魂业火余烬。',
    duration: 0.58,
    create: function (env) {
      var F = fit(['#260508', '#6e0d12', '#bd1c12', '#f24b18', '#ff8c28', '#ffd866', '#fff8d6', '#ffffff'], 8);
      var R = new Rng(env.seed);
      var origin = env.origin, target = env.primaryTarget;
      var sK = env.isPortrait ? 0.88 : 1.12;
      var topY = Math.max(4, target.headY - 82 * sK);
      var tx = target.x, ty = target.y, footY = target.footY;

      var mainBolt = zigzag(R, tx + R.range(-5, 5), topY, tx, footY, 0.22, 0.36);
      var coilL = zigzag(R, tx - 10 * sK, topY + 8, tx - 14 * sK, footY - 4, 0.3, 0.45);
      var coilR = zigzag(R, tx + 10 * sK, topY + 8, tx + 14 * sK, footY - 4, 0.3, 0.45);

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights();
      var T_HIT = 0.115, t = 0, castSent = false, hitSent = false;

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'cast', casterId: origin.id }); }
          if (!hitSent && t >= T_HIT) {
            hitSent = true;
            env.hit({ stop: 0.036, shake: 0.24, amp: 5.5, targetIds: [target.id], skin: 'burn', damage: Math.round(620 + R.range(-30, 50)), crit: true, badge: '丙火劫雷·业火+1' });
            lights.add(tx, ty, 80 * sK, F[3], 1.0, 0.3);
            lights.add(tx, ty, 34 * sK, WHITE, 1.0, 0.09);
            for (var i = 0; i < 74; i++) {
              var a = R.range(0, TAU), sp = R.range(115, 380) * sK;
              ps.spawn(P.SPARK, tx + R.range(-7, 7), ty + R.range(-18, 10), Math.cos(a) * sp, Math.sin(a) * sp - 65, R.range(0.16, 0.38));
            }
            for (var f = 0; f < 18; f++) {
              var af = R.range(0, TAU), sf = R.range(50, 180) * sK;
              ps.spawn(P.FIRE, tx + R.range(-8, 8), footY - R.range(2, 24), Math.cos(af) * sf, -R.range(45, 165) * sK, R.range(0.16, 0.34), 0, R.range(3.2, 6.2) * sK, 0, PF.SMOKES);
            }
            for (var e = 0; e < 24; e++) {
              ps.spawn(P.EMBER, tx + R.range(-20, 20) * sK, footY - R.range(4, 34) * sK, R.range(-55, 55), -R.range(40, 120), R.range(0.22, 0.42), F[3], R.range(1.2, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.07, t) * (1 - smooth(0.35, 0.56, t));
          if (ck > 0.02) {
            p.disc(tx, topY + 6, 30 * sK, F[0], 0.8 * ck);
            p.disc(tx - 18 * sK, topY + 8, 19 * sK, F[1], 0.62 * ck);
            p.disc(tx + 18 * sK, topY + 8, 19 * sK, F[1], 0.62 * ck);
            p.glow(tx, topY + 8, 42 * sK, F[3], 0.48 * ck);
          }
          if (t >= T_HIT) {
            var age = t - T_HIT, u = clamp(age / 0.36);
            scorchFloor(p, tx, footY, 32 * sK, 1 - u, 1 - smooth(0.22, 0.44, age), 5);
            band(p, tx, footY, (10 + 44 * ease.outCubic(u)) * sK, 0.22, 5.4 * (1 - u), 1 - u, [F[1], F[3], F[5], WHITE], function (g) { return Math.sin(g) < 0; }, u < 0.22);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < T_HIT + 0.03) {
            var lu = clamp(t / T_HIT);
            band(p, tx, footY, (32 - 12 * lu) * sK, 0.22, 2.5, 0.4 + 0.6 * lu, [F[2], F[4], F[6], WHITE]);
          }
          if (t >= T_HIT && t < 0.5) {
            var age = t - T_HIT, fk = 1 - age / 0.385;
            if (age < 0.16) {
              var bk = 1 - age / 0.16;
              p.beam(tx, topY, tx, footY, (13 * bk + 2) * sK, function (u, v) { return v < 0.36 ? WHITE : v < 0.68 ? F[5] : F[3]; }, bk);
              p.glowLine(tx, topY, tx, footY, 22 * sK, F[3], 0.65 * bk);
            }
            strokeBolt(p, mainBolt, (3.8 * fk + 0.8) * sK, F, fk);
            crackleBolt(p, coilL, fk * 0.85, F, 0.42);
            crackleBolt(p, coilR, fk * 0.85, F, 0.42);
            band(p, tx, footY, (10 + 44 * ease.outCubic(clamp(age / 0.36))) * sK, 0.22, 5.4 * fk, fk, [F[1], F[3], F[5], WHITE], function (g) { return Math.sin(g) >= 0; }, age < 0.08);
            if (age < 0.16) flare(p, tx, ty, 36 * sK * (1 - age / 0.16), 1 - age / 0.16, F);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 3. 三阶 · 九霄天雷（紫金三连贯顶 + 叠三层雷印）
  // =========================================================================
  FX.register({
    id: 'tribulation.jiuxiao-tianlei',
    category: 'tribulation',
    casterIsEnemy: true,
    name: '三阶·九霄天雷',
    subtitle: '紫金三连 · 轰顶叠雷印',
    element: 'wood',
    elementLabel: '紫金雷',
    targetMode: 'single',
    glyph: '霄',
    accent: '#c084fc',
    tags: ['紫金三连雷', '三重雷印叠层', '高频震屏'],
    desc: '三阶渡劫天雷：三道紫金九霄神雷从不同天穹方位疾速连环轰顶，每次命中叠亮一层易伤雷印。',
    duration: 0.6,
    create: function (env) {
      var V = fit(['#1c0936', '#4c1485', '#8b32d9', '#c066ff', '#e8b3ff', '#fff0b8', '#ffffff'], 7);
      var GOLD = fit(FX.PAL.gold, 7);
      var R = new Rng(env.seed);
      var origin = env.origin, target = env.primaryTarget;
      var sK = env.isPortrait ? 0.88 : 1.12;
      var topY = Math.max(4, target.headY - 84 * sK);
      var tx = target.x, ty = target.y, footY = target.footY;

      var strikes = [
        { t0: 0.075, sx: tx - 24 * sK, bolt: zigzag(R, tx - 24 * sK, topY, tx - 3, footY, 0.24, 0.38), hit: false, col: V },
        { t0: 0.195, sx: tx + 24 * sK, bolt: zigzag(R, tx + 24 * sK, topY, tx + 3, footY, 0.24, 0.38), hit: false, col: GOLD },
        { t0: 0.315, sx: tx, bolt: zigzag(R, tx, topY - 4, tx, footY, 0.2, 0.35), hit: false, col: V, heavy: true },
      ];

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, GOLD[5], V[4], V[3]] });
      var lights = new Lights();
      var t = 0, castSent = false;

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'cast', casterId: origin.id }); }
          for (var i = 0; i < strikes.length; i++) {
            var st = strikes[i];
            if (!st.hit && t >= st.t0) {
              st.hit = true;
              env.hit({
                stop: st.heavy ? 0.036 : 0.022,
                shake: st.heavy ? 0.22 : 0.12,
                amp: st.heavy ? 6.0 : 3.8,
                targetIds: [target.id],
                skin: i === 1 ? 'gold' : 'void',
                damage: Math.round(420 + i * 75 + R.range(-20, 35)),
                crit: !!st.heavy,
                badge: '九霄雷印×' + (i + 1),
              });
              lights.add(tx, ty, (st.heavy ? 82 : 58) * sK, i === 1 ? GOLD[4] : V[3], 0.95, 0.22);
              for (var k = 0; k < (st.heavy ? 42 : 26); k++) {
                var a = R.range(0, TAU), sp = R.range(110, 370) * sK;
                ps.spawn(P.SPARK, tx + R.range(-6, 6), ty + R.range(-14, 10), Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.14, 0.32));
              }
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.06, t) * (1 - smooth(0.42, 0.59, t));
          if (ck > 0.02) {
            p.disc(tx, topY + 6, 36 * sK, V[0], 0.82 * ck);
            p.disc(tx - 24 * sK, topY + 10, 22 * sK, V[1], 0.62 * ck);
            p.disc(tx + 24 * sK, topY + 10, 22 * sK, V[1], 0.62 * ck);
            p.glow(tx, topY + 8, 48 * sK, V[3], 0.45 * ck);
          }
          for (var i = 0; i < strikes.length; i++) {
            var age = t - strikes[i].t0;
            if (age < 0 || age > 0.24) continue;
            var u = age / 0.24;
            band(p, tx, footY, (10 + (32 + i * 8) * ease.outCubic(u)) * sK, 0.22, 4.2 * (1 - u), 1 - u, [V[1], V[3], GOLD[5], WHITE], function (g) { return Math.sin(g) < 0; }, u < 0.25);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var hitCount = 0;
          for (var i = 0; i < strikes.length; i++) {
            var st = strikes[i], age = t - st.t0;
            if (age < 0) continue;
            hitCount++;
            if (age < 0.24) {
              var fk = 1 - age / 0.24;
              if (age < 0.1) {
                var bk = 1 - age / 0.1;
                p.beam(st.sx, topY, tx, footY, (st.heavy ? 12 : 8) * bk * sK, function (u, v) { return v < 0.48 ? WHITE : (i === 1 ? GOLD[5] : V[4]); }, bk);
                p.glowLine(st.sx, topY, tx, footY, 18 * sK, i === 1 ? GOLD[4] : V[3], 0.6 * bk);
              }
              strokeBolt(p, st.bolt, (st.heavy ? 4.2 : 3.0) * fk * sK, st.col, fk);
              band(p, tx, footY, (10 + (32 + i * 8) * ease.outCubic(age / 0.24)) * sK, 0.22, 4.2 * fk, fk, [V[1], V[3], GOLD[5], WHITE], function (g) { return Math.sin(g) >= 0; }, age < 0.06);
              if (age < 0.12) flare(p, tx, ty, (st.heavy ? 36 : 24) * sK * (1 - age / 0.12), 1 - age / 0.12, st.col);
            }
          }
          // 头顶逐层亮起的紫金「雷印」叠层光环
          if (hitCount > 0 && t < 0.58) {
            var rf = 1 - smooth(0.45, 0.58, t);
            for (var r = 0; r < hitCount; r++) {
              drawBaguaArray(p, tx, target.headY - 8 * sK, (10 + r * 5) * sK, (4 + r * 2) * sK, t * (r % 2 ? -5 : 5), V[3], GOLD[5], rf * 0.9, 6);
            }
            drawGlyphIcon(p, tx, target.headY - 12 * sK, 'thunder', 6.5 * sK, GOLD[5], WHITE, rf);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 4. 四阶 · 都天神雷（暗紫雷眼蓄势 + 粗柱双倍破盾 + 燃灵吸蓝真伤）
  // =========================================================================
  FX.register({
    id: 'tribulation.dutian-shenlei',
    category: 'tribulation',
    casterIsEnemy: true,
    name: '四阶·都天神雷',
    subtitle: '暗紫雷眼 · 双倍破盾燃灵真伤',
    element: 'wood',
    elementLabel: '都天雷',
    targetMode: 'single',
    glyph: '都',
    accent: '#9333ea',
    tags: ['高空暗紫雷眼', '双倍破盾崩片', '燃灵吸蓝真伤'],
    desc: '四阶渡劫天雷：天穹骤裂巨型暗紫「都天雷眼」，轰降粗壮紫雷柱震碎护盾并倒吸蓝白灵力造成真伤。',
    duration: 0.6,
    create: function (env) {
      var V = fit(['#120424', '#380b6b', '#6d1dc4', '#a855f7', '#d8b4fe', '#f3e8ff', '#ffffff'], 7);
      var QI = fit(FX.PAL.water, 7);
      var R = new Rng(env.seed);
      var origin = env.origin, target = env.primaryTarget;
      var sK = env.isPortrait ? 0.88 : 1.12;
      var eyeY = Math.max(16, target.headY - 68 * sK);
      var tx = target.x, ty = target.y, footY = target.footY;

      var mainBolt = zigzag(R, tx, eyeY + 8, tx, footY, 0.16, 0.34);
      var snakeL = zigzag(R, tx - 14 * sK, eyeY + 10, tx - 12 * sK, footY, 0.34, 0.44);
      var snakeR = zigzag(R, tx + 14 * sK, eyeY + 10, tx + 12 * sK, footY, 0.34, 0.44);
      var cracks = [floorCrack(R, -1, 40 * sK), floorCrack(R, 1, 42 * sK), floorCrack(R, -1, 22 * sK), floorCrack(R, 1, 24 * sK)];

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, V[5], V[3], QI[5]] });
      var shards = new Bits({ ground: function () { return footY; } });
      var lights = new Lights();
      var T_HIT = 0.155, t = 0, castSent = false, hitSent = false;

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + shards.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'cast', casterId: origin.id }); }
          // 雷眼蓄势期吸聚蓝白灵力微粒
          if (t < T_HIT && R.chance(0.85)) {
            var aa = R.range(0, TAU), dd = R.range(18, 38) * sK;
            var px = tx + Math.cos(aa) * dd, py = eyeY + Math.sin(aa) * dd * 0.55;
            ps.spawn(P.STREAK, px, py, (tx - px) * 7, (eyeY - py) * 7, 0.1, V[4]);
          }
          if (!hitSent && t >= T_HIT) {
            hitSent = true;
            env.hit({ stop: 0.042, shake: 0.28, amp: 6.6, targetIds: [target.id], skin: 'void', damage: Math.round(980 + R.range(-40, 70)), crit: true, badge: '都天破盾·燃灵20%' });
            lights.add(tx, ty, 92 * sK, V[3], 1.0, 0.32);
            lights.add(tx, ty, 42 * sK, WHITE, 1.0, 0.1);
            // 92 颗暗紫/白电浆火花 + 20 块崩碎护盾晶块 + 28 缕蓝白燃灵抽离丝线
            for (var i = 0; i < 92; i++) {
              var a = R.range(0, TAU), sp = R.range(120, 420) * sK;
              ps.spawn(P.SPARK, tx + R.range(-8, 8), ty + R.range(-18, 12), Math.cos(a) * sp, Math.sin(a) * sp - 65, R.range(0.16, 0.38));
            }
            for (var s = 0; s < 20; s++) {
              var a2 = R.range(0, TAU), sp2 = R.range(120, 310) * sK;
              shards.add({ kind: B.CHUNK, x: tx + R.range(-10, 10), y: ty + R.range(-12, 8), vx: Math.cos(a2) * sp2, vy: Math.sin(a2) * sp2 - 70, g: 1.0, drag: 0.45, bounce: 0.3, life: R.range(0.24, 0.4), a: R.range(0, TAU), va: R.range(-18, 18), s: R.range(1.6, 3.2) * sK });
            }
            for (var m = 0; m < 28; m++) {
              ps.spawn(P.MOTE, tx + R.range(-18, 18) * sK, ty + R.range(-10, 14), R.range(-25, 25), -R.range(120, 260) * sK, R.range(0.2, 0.38), m % 2 ? QI[6] : WHITE, R.range(1.0, 1.8));
            }
          }
          shards.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0, 0.08, t) * (1 - smooth(0.4, 0.59, t));
          if (ck > 0.02) {
            p.disc(tx, eyeY, 34 * sK, V[0], 0.88 * ck);
            p.disc(tx - 24 * sK, eyeY + 3, 20 * sK, V[1], 0.65 * ck);
            p.disc(tx + 24 * sK, eyeY + 3, 20 * sK, V[1], 0.65 * ck);
          }
          if (t >= T_HIT) {
            var age = t - T_HIT, u = clamp(age / 0.34), fade = 1 - smooth(0.24, 0.42, age);
            band(p, tx, footY, (12 + 52 * ease.outCubic(u)) * sK, 0.22, 6.0 * (1 - u), 1 - u, [V[1], V[3], V[5], WHITE], function (g) { return Math.sin(g) < 0; }, u < 0.24);
            for (var ci = 0; ci < cracks.length; ci++) {
              var cr = cracks[ci];
              for (var k = 1; k < cr.length; k++) p.line(tx + cr[k - 1][0], footY + cr[k - 1][1], tx + cr[k][0], footY + cr[k][1], age < 0.14 ? WHITE : V[4], fade);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 高空巨型暗紫「都天雷眼」怒睁
          var ek = smooth(0, 0.1, t) * (1 - smooth(0.38, 0.58, t));
          if (ek > 0.02) {
            var open = ease.outExpo(clamp(t / 0.13));
            var ew = 28 * sK * open, eh = 13 * sK * open;
            p.ellipse(tx, eyeY, ew, eh, V[1], 0.92 * ek);
            p.ellipse(tx, eyeY, ew * 0.72, eh * 0.78, V[3], 0.95 * ek);
            p.circle(tx, eyeY, Math.max(2, eh * 0.62), V[0], ek);
            p.circle(tx, eyeY, Math.max(1.5, eh * 0.34), t >= T_HIT ? WHITE : V[5], ek);
            p.line(tx - ew * 1.15, eyeY, tx, eyeY - eh * 1.05, V[5], ek);
            p.line(tx, eyeY - eh * 1.05, tx + ew * 1.15, eyeY, V[5], ek);
            p.line(tx - ew * 1.15, eyeY, tx, eyeY + eh * 1.05, V[4], ek);
            p.line(tx, eyeY + eh * 1.05, tx + ew * 1.15, eyeY, V[4], ek);
            p.glow(tx, eyeY, 44 * sK, V[3], 0.55 * ek);
          }
          if (t >= T_HIT && t < 0.55) {
            var age = t - T_HIT, fk = 1 - age / 0.395;
            if (age < 0.2) {
              var bk = 1 - age / 0.2;
              p.beam(tx, eyeY + 4, tx, footY, (18 * bk + 2.5) * sK, function (u, v) { return v < 0.36 ? WHITE : v < 0.72 ? V[4] : V[2]; }, bk);
              p.glowLine(tx, eyeY + 4, tx, footY, 26 * sK, V[3], 0.68 * bk);
            }
            strokeBolt(p, mainBolt, (4.6 * fk + 0.8) * sK, V, fk);
            crackleBolt(p, snakeL, fk * 0.9, V, 0.42);
            crackleBolt(p, snakeR, fk * 0.9, V, 0.42);
            // 蓝白燃灵抽离丝线（由目标倒吸向雷眼）
            if (age < 0.28) {
              var mu = age / 0.28;
              for (var s = -1; s <= 1; s += 2) {
                var sx = tx + s * 10 * sK * (1 - mu * 0.5);
                p.line(sx, ty, tx + s * 4 * sK, eyeY + 6, QI[5], (1 - mu) * 0.85);
              }
            }
            band(p, tx, footY, (12 + 52 * ease.outCubic(clamp(age / 0.34))) * sK, 0.22, 6.0 * fk, fk, [V[1], V[3], V[5], WHITE], function (g) { return Math.sin(g) >= 0; }, age < 0.08);
            if (age < 0.16) flare(p, tx, ty, 40 * sK * (1 - age / 0.16), 1 - age / 0.16, V);
          }
          // 崩碎的六角护盾晶块
          for (var si = 0; si < shards.list.length; si++) {
            var b = shards.list[si];
            p.circle(b.x, b.y, b.s * 0.65, si % 2 ? QI[6] : WHITE, Math.min(1, b.life / 0.14));
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 5. 五阶终极 · 寂灭黑雷（全黑墨渊坍缩 + 漆黑吸光核心惨白电裂巨柱 + 暗墨电蛇 + 自动触发归寂）
  // =========================================================================
  FX.register({
    id: 'tribulation.jimie-heilei',
    category: 'tribulation',
    casterIsEnemy: true,
    name: '五阶·寂灭黑雷',
    subtitle: '全黑墨渊 · 惨白电纹+归寂定格',
    element: 'none',
    elementLabel: '寂灭黑雷',
    targetMode: 'single',
    glyph: '寂',
    accent: '#e2e8f0',
    tags: ['黑日吸光坍缩', '漆黑核心惨白电纹', '暗墨电蛇+归寂3s'],
    desc: '九重寂灭劫云终极压轴：天穹坍缩为漆黑墨日，轰落全黑吸光核心与惨白锯齿电裂纹巨雷，命中后触发 3 秒归寂定格！',
    duration: 0.6,
    create: function (env) {
      var INK = fit(['#020205', '#0a0a12', '#1d1d2b', '#47475e', '#94a3b8', '#e2e8f0', '#ffffff'], 7);
      var R = new Rng(env.seed);
      var origin = env.origin, target = env.primaryTarget;
      var sK = env.isPortrait ? 0.88 : 1.15;
      var sunY = Math.max(18, target.headY - 70 * sK);
      var tx = target.x, ty = target.y, footY = target.footY;

      var snakes = [];
      for (var sn = 0; sn < 6; sn++) {
        var ox = (sn - 2.5) * 9 * sK;
        snakes.push(zigzag(R, tx + ox, sunY + 6, tx + ox * 1.45, footY + R.range(-10, 6), 0.36, 0.45));
      }
      var cracks = [];
      for (var cr = 0; cr < 6; cr++) {
        cracks.push(floorCrack(R, cr % 2 ? 1 : -1, (26 + cr * 6) * sK));
      }

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, INK[5], INK[4], INK[2]] });
      var lights = new Lights();
      var T_STRIKE = 0.145, t = 0, castSent = false, hitSent = false;

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'cast', casterId: origin.id }); }
          // 蓄势吸光坍缩：黑白因果丝狂吸向天穹漆黑墨日
          if (t < T_STRIKE) {
            for (var k = 0; k < 3; k++) {
              var aa = R.range(0, TAU), dd = R.range(24, 52) * sK;
              var px = tx + Math.cos(aa) * dd, py = sunY + Math.sin(aa) * dd * 0.7;
              ps.spawn(P.STREAK, px, py, (tx - px) * 8.5, (sunY - py) * 8.5, 0.095, k === 0 ? WHITE : INK[4]);
            }
          }
          if (!hitSent && t >= T_STRIKE) {
            hitSent = true;
            env.hit({
              stop: 0.048,
              shake: 0.32,
              amp: 7.5,
              targetIds: [target.id],
              skin: 'black',
              damage: Math.round(1680 + R.range(-60, 120)),
              crit: true,
              badge: '寂灭黑雷·归寂3s',
            });
            lights.add(tx, ty, 88 * sK, INK[5], 0.9, 0.24);
            // 88 颗惨白极光火星 + 26 团翻涌漆黑墨雾 + 22 颗惨白星裂
            for (var i = 0; i < 88; i++) {
              var a = R.range(0, TAU), sp = R.range(130, 460) * sK;
              ps.spawn(P.SPARK, tx + R.range(-10, 10), ty + R.range(-22, 12), Math.cos(a) * sp, Math.sin(a) * sp - 70, R.range(0.16, 0.4));
            }
            for (var m = 0; m < 26; m++) {
              var sd = R.sign();
              ps.spawn(P.SMOKE, tx + sd * R.range(4, 22) * sK, footY - R.range(2, 30), sd * R.range(50, 185) * sK, -R.range(18, 68), R.range(0.24, 0.42), INK[1], R.range(4.8, 8.5) * sK, 0, PF.BIG);
            }
            for (var s = 0; s < 22; s++) {
              ps.spawn(P.STAR, tx + R.range(-36, 36) * sK, ty + R.range(-34, 22) * sK, R.range(-35, 35), -R.range(10, 50), R.range(0.18, 0.38), s % 3 ? WHITE : INK[4], R.range(1.1, 2.5));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 漆黑吸光压迫场（局部 unlight 吞噬周边光线，绝不拖慢帧率）
          var dk = smooth(0, 0.1, t) * (1 - smooth(0.42, 0.59, t));
          if (dk > 0.02) {
            unlight(p, tx, ty, 64 * sK * dk, 0.9 * dk);
            unlight(p, tx, sunY, 44 * sK * dk, 0.95 * dk);
          }
          if (t >= T_STRIKE) {
            var age = t - T_STRIKE, u = clamp(age / 0.38), fade = 1 - smooth(0.26, 0.45, age);
            scorchFloor(p, tx, footY, 44 * sK, 1 - u, fade, 5);
            band(p, tx, footY, (12 + 64 * ease.outCubic(u)) * sK, 0.22, 6.8 * (1 - u), 1 - u, [INK[0], INK[2], INK[5], WHITE], function (g) { return Math.sin(g) < 0; }, u < 0.22);
            for (var ci = 0; ci < cracks.length; ci++) {
              var cr = cracks[ci];
              for (var k = 1; k < cr.length; k++) {
                p.line(tx + cr[k - 1][0], footY + cr[k - 1][1] + 1, tx + cr[k][0], footY + cr[k][1] + 1, BLACK, fade);
                p.line(tx + cr[k - 1][0], footY + cr[k - 1][1], tx + cr[k][0], footY + cr[k][1], age < 0.15 ? WHITE : INK[5], fade);
              }
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 天穹漆黑墨日 + 惨白爱因斯坦光环
          var sk = smooth(0, 0.11, t) * (1 - smooth(0.4, 0.59, t));
          if (sk > 0.02) {
            var sr = (12 + 8 * ease.outExpo(clamp(t / T_STRIKE))) * sK * sk;
            p.circle(tx, sunY, sr + 2.5, WHITE, sk * 0.95);
            p.circle(tx, sunY, sr, BLACK, sk);
            halo(p, tx, sunY, sr, sr + 5.5 * sK, WHITE, 0.72 * sk);
          }
          // 漆黑吸光核心 + 惨白电纹边界的通天寂灭黑雷柱！
          if (t >= T_STRIKE && t < 0.56) {
            var age = t - T_STRIKE, fk = 1 - age / 0.415;
            if (age < 0.28) {
              var bk = 1 - age / 0.28;
              var wOuter = (22 * bk + 4) * sK;
              // 外圈惨白刺目电芒边 + 内芯深邃纯黑墨柱！
              p.beam(tx, sunY, tx, footY, wOuter, function (u, v) {
                if (age < 0.04) return v < 0.5 ? WHITE : BLACK; // 反色英雄帧
                return v > 0.76 ? WHITE : v > 0.62 ? INK[4] : BLACK;
              }, Math.min(1, bk * 1.4));
              p.glowLine(tx, sunY, tx, footY, 24 * sK, INK[5], 0.42 * bk);
            }
            // 6 条狂舞的暗墨与惨白双色电蛇
            for (var sn = 0; sn < snakes.length; sn++) {
              strokeBolt(p, snakes[sn], (sn % 2 ? 2.4 : 3.2) * fk * sK, sn % 2 ? [INK[0], INK[2], INK[5], WHITE] : [BLACK, INK[1], WHITE, WHITE], fk);
            }
            band(p, tx, footY, (12 + 64 * ease.outCubic(clamp(age / 0.38))) * sK, 0.22, 6.8 * fk, fk, [INK[0], INK[2], INK[5], WHITE], function (g) { return Math.sin(g) >= 0; }, age < 0.08);
            // 冲击波裂空惨白圆环 + 墨色星爆
            if (age < 0.24) {
              var ru = age / 0.24;
              p.ring(tx, ty, (12 + 54 * ease.outCubic(ru)) * sK, Math.max(1.4, 4.5 * (1 - ru)), ru < 0.25 ? WHITE : INK[5], 1 - ru);
              flare(p, tx, ty, 44 * sK * (1 - ru), 1 - ru, [INK[0], INK[2], INK[5], WHITE]);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 6~10. 五大渡劫专属 Buff（S 级像素体渲染重铸：麻痹 · 业火 · 雷印 · 因果 · 归寂）
  // =========================================================================

  /** 像素实体「立体天道因果魔眼」（外弧眼睑 + 发光紫金虹膜 + 纵裂瞳孔） */
  function drawKarmaEye(p, cx, cy, rx, ry, openK, pal, alpha) {
    if (alpha <= 0.02 || openK <= 0.04) return;
    var h = ry * openK;
    // 尖角菱弧眼睑外轮廓（深紫瞳底 + 惨白高光边）
    p.poly([
      [cx - rx, cy],
      [cx - rx * 0.45, cy - h],
      [cx + rx * 0.45, cy - h],
      [cx + rx, cy],
      [cx + rx * 0.45, cy + h],
      [cx - rx * 0.45, cy + h],
    ], pal[0], alpha * 0.94);
    p.line(cx - rx, cy, cx - rx * 0.45, cy - h, pal[3], alpha);
    p.line(cx - rx * 0.45, cy - h, cx + rx * 0.45, cy - h, WHITE, alpha);
    p.line(cx + rx * 0.45, cy - h, cx + rx, cy, pal[3], alpha);
    p.line(cx - rx, cy, cx - rx * 0.45, cy + h, pal[2], alpha * 0.85);
    p.line(cx - rx * 0.45, cy + h, cx + rx * 0.45, cy + h, pal[3], alpha * 0.85);
    p.line(cx + rx * 0.45, cy + h, cx + rx, cy, pal[2], alpha * 0.85);
    // 发光虹膜与垂直妖瞳
    var ir = Math.min(h * 0.82, rx * 0.44);
    if (ir > 1.2) {
      p.circle(cx, cy, ir, pal[3], alpha);
      p.circle(cx, cy, ir * 0.65, WHITE, alpha * 0.9);
      p.beam(cx, cy - ir * 0.85, cx, cy + ir * 0.85, Math.max(1.2, ir * 0.36), BLACK, alpha);
    }
  }

  /** 像素精致大时钟盘（双圈表盘 + 12 刻度 + 可急转骤停指针） */
  function drawFrozenClock(p, cx, cy, r, angleMin, angleHr, pal, alpha) {
    if (alpha <= 0.02 || r < 5) return;
    p.circle(cx, cy, r, pal[0], alpha * 0.68);
    p.ring(cx, cy, r, 1.8, WHITE, alpha);
    p.ring(cx, cy, r * 0.82, 1.0, pal[2], alpha * 0.72);
    for (var i = 0; i < 12; i++) {
      var a = (i * TAU) / 12 - Math.PI * 0.5;
      var inner = i % 3 === 0 ? r * 0.64 : r * 0.76;
      p.line(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner, cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92, i % 3 === 0 ? WHITE : pal[3], alpha);
    }
    // 时针与分针
    p.beam(cx, cy, cx + Math.cos(angleHr) * r * 0.48, cy + Math.sin(angleHr) * r * 0.48, 1.8, pal[3], alpha);
    p.beam(cx, cy, cx + Math.cos(angleMin) * r * 0.74, cy + Math.sin(angleMin) * r * 0.74, 1.3, WHITE, alpha);
    p.disc(cx, cy, 1.8, WHITE, alpha);
  }

  FX.register({
    id: 'buff.mabi',
    category: 'tribulation',
    casterIsEnemy: true,
    buffLabel: '麻痹',
    buffKind: 'tribulation',
    name: '渡劫Buff·麻痹',
    subtitle: '四角高压电笼 · 降闪避/化解/行速',
    element: 'wood',
    elementLabel: '雷劫状态',
    targetMode: 'single',
    glyph: '痹',
    accent: '#facc15',
    tags: ['四角高压雷桩电笼', '六线抽搐闪电网', '常驻麻痹电锁'],
    desc: '乙木神雷与定神符附加：四角升起高压雷桩织成密闭青黄电笼锁身，每层降低 20% 闪避/化解与 10 点行速。',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#0f2416', '#15803d', '#34d399', '#facc15', '#fef08a', '#ffffff'], 6);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.86 : 1.08;
      var dx = 20 * sK, yTop = u.headY - 4 * sK, yBot = u.footY - 2;
      var bolts = [
        zigzag(R, u.x - dx, yTop, u.x + dx, yTop, 0.3, 0.42),
        zigzag(R, u.x - dx, u.y, u.x + dx, u.y, 0.34, 0.44),
        zigzag(R, u.x - dx, yTop, u.x + dx, yBot, 0.28, 0.4),
        zigzag(R, u.x + dx, yTop, u.x - dx, yBot, 0.28, 0.4),
      ];
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.05) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'lightning', badge: '麻痹 · 闪避/行速↓' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), sp = R.range(75, 250) * sK;
              ps.spawn(P.SPARK, u.x + R.range(-12, 12), u.y + R.range(-14, 12), Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.14, 0.34));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          band(p, u.x, u.footY, (14 + 18 * ease.outCubic(clamp(t / 0.36))) * sK, 0.24, 3.6 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
          // 左右双立高压雷桩柱
          var rise = ease.outBack(clamp(t / 0.1));
          for (var s = -1; s <= 1; s += 2) {
            var px = u.x + s * dx, top = yBot - (yBot - yTop) * rise;
            p.beam(px, yBot, px, top, 2.6 * sK, C[2], fk * 0.92);
            p.disc(px, top, 3.2 * sK, WHITE, fk);
          }
        },
        draw: function (p) {
          var fk = 1 - smooth(0.28, 0.54, t);
          for (var i = 0; i < bolts.length; i++) {
            strokeBolt(p, bolts[i], (i < 2 ? 1.85 : 1.45) * fk * sK, C, fk * 0.92);
          }
          band(p, u.x, u.footY, (14 + 18 * ease.outCubic(clamp(t / 0.36))) * sK, 0.24, 3.0 * fk, fk, C, function (g) { return Math.sin(g) >= 0; });
          p.glow(u.x, u.y, 26 * sK, C[3], 0.22 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#0f2416', '#34d399', '#facc15', '#fef08a', '#ffffff'], 5);
      return {
        countParticles: function () { return 8; },
        drawBack: function (p, t, anc) {
          var pulse = 0.65 + 0.3 * Math.sin(t * 9);
          band(p, anc.x, anc.footY, anc.w * 0.65, 0.22, 2.0, pulse * 0.72, C, function (g) { return Math.sin(g) < 0; });
          // 两侧微型导电桩
          for (var s = -1; s <= 1; s += 2) {
            var px = anc.x + s * anc.w * 0.56;
            p.line(px, anc.footY, px, anc.headY + 4, C[1], 0.65);
            p.dot(px, anc.headY + 4, WHITE, 0.9);
          }
        },
        draw: function (p, t, anc) {
          var tick = Math.floor(t * 11), rx = anc.w * 0.56;
          for (var i = 0; i < 3; i++) {
            var y = anc.headY + 6 + i * (anc.h * 0.36);
            var jx = anc.x + Math.sin(tick * 3.7 + i * 2.1) * 6;
            var jy = y + Math.cos(tick * 5.3 + i) * 5;
            p.line(anc.x - rx, y, jx, jy, i % 2 ? C[2] : C[1], 0.88);
            p.line(jx, jy, anc.x + rx, y + Math.sin(tick + i) * 3, WHITE, 0.88);
          }
          p.glow(anc.x, anc.y, 20, C[2], 0.16);
        },
      };
    },
  });

  FX.register({
    id: 'buff.yehuo',
    category: 'tribulation',
    casterIsEnemy: true,
    buffLabel: '业火',
    buffKind: 'tribulation',
    name: '渡劫Buff·业火',
    subtitle: '黑芯猩红业火舌 · 断疗与跳伤',
    element: 'fire',
    elementLabel: '劫火状态',
    targetMode: 'single',
    glyph: '业',
    accent: '#ef4444',
    tags: ['黑芯暗红真火舌群', '劈碎碧绿断疗印', '常驻噬魂业火'],
    desc: '丙火劫雷附加：每秒按自身(双攻+双抗)×10% 跳火伤并施加每层 15 点减疗；黑芯猩红真火舌缠身舔舐并劈碎绿色疗愈印！',
    duration: 0.56,
    create: function (env) {
      var F = fit(['#140206', '#5e0814', '#b91c1c', '#ef4444', '#fb923c', '#fde047', '#ffffff'], 7);
      var HEAL = fit(['#052e16', '#16a34a', '#4ade80', '#bbf7d0'], 4);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, F[5], F[3], F[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.04) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'burn', damage: Math.round(240 + R.range(-15, 25)), badge: '业火焚身·减疗' });
            for (var i = 0; i < 52; i++) {
              var a = R.range(0, TAU), sp = R.range(65, 225) * sK;
              ps.spawn(i % 4 === 0 ? P.EMBER : P.SPARK, u.x + R.range(-10, 10), u.y + R.range(-10, 10), Math.cos(a) * sp, Math.sin(a) * sp - 60, R.range(0.18, 0.38), F[3], 1.6);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.56, t);
          unlight(p, u.x, u.y, 26 * sK * fk, 0.52 * fk);
          scorchFloor(p, u.x, u.footY, 28 * sK, 1 - clamp(t / 0.5), fk, 5);
          // 5 簇缠身窜起的高密黑芯暗红真火舌
          var hK = ease.outBack(clamp(t / 0.14));
          for (var f = -2; f <= 2; f++) {
            var fx = u.x + f * 9 * sK;
            var fh = (24 + (2 - Math.abs(f)) * 8) * sK * hK;
            drawFlame(p, fx, u.footY + 2, 5.8 * sK, fh, F, t * 18 + f * 1.6, fk * 0.95, f + 4);
          }
        },
        draw: function (p) {
          var fk = 1 - smooth(0.3, 0.56, t);
          // 被业火劈成左右裂片的绿色「断疗十字禁印」
          var split = ease.outCubic(clamp((t - 0.06) / 0.24)) * 7 * sK;
          var cy = u.y - 4 * sK;
          p.poly([[u.x - 7 * sK - split, cy - 2 * sK], [u.x - 1 - split, cy - 2 * sK], [u.x - 1 - split, cy + 2 * sK], [u.x - 7 * sK - split, cy + 2 * sK]], HEAL[2], fk * 0.85);
          p.poly([[u.x + 1 + split, cy - 2 * sK], [u.x + 7 * sK + split, cy - 2 * sK], [u.x + 7 * sK + split, cy + 2 * sK], [u.x + 1 + split, cy + 2 * sK]], HEAL[2], fk * 0.85);
          // 斜劈禁疗赤黑火刃痕
          p.beam(u.x - 11 * sK, cy + 10 * sK, u.x + 11 * sK, cy - 10 * sK, 2.4 * fk * sK, F[3], fk);
          p.line(u.x - 11 * sK, cy + 10 * sK, u.x + 11 * sK, cy - 10 * sK, F[5], fk);
          p.glow(u.x, u.y, 34 * sK, F[2], 0.44 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var F = fit(['#140206', '#7f1d1d', '#dc2626', '#f97316', '#fde047', '#ffffff'], 6);
      return {
        countParticles: function () { return 9; },
        drawBack: function (p, t, anc) {
          band(p, anc.x, anc.footY, anc.w * 0.66, 0.22, 2.2, 0.78, F, function (g) { return Math.sin(g) < 0; });
          drawFlame(p, anc.x, anc.footY + 2, 6.2, 22, F, t * 14, 0.82, 1);
        },
        draw: function (p, t, anc) {
          drawFlame(p, anc.x - anc.w * 0.42, anc.footY + 1, 4.2, 15, F, t * 15 + 1.8, 0.82, 2);
          drawFlame(p, anc.x + anc.w * 0.42, anc.footY + 1, 4.2, 15, F, t * 15 + 3.6, 0.82, 3);
          p.glow(anc.x, anc.y, 20, F[2], 0.2);
        },
      };
    },
  });

  FX.register({
    id: 'buff.leiyin',
    category: 'tribulation',
    casterIsEnemy: true,
    buffLabel: '雷印×3',
    buffKind: 'tribulation',
    name: '渡劫Buff·雷印',
    subtitle: '九霄紫金六芒印 · 每层+20%易伤',
    element: 'wood',
    elementLabel: '易伤印记',
    targetMode: 'single',
    glyph: '印',
    accent: '#d8b4fe',
    tags: ['六芒紫金九霄印', '三雷珠拖尾公转', '垂直易伤锁定'],
    desc: '九霄天雷附加：头顶凝现双层逆旋紫金六芒雷印与三颗拖尾天雷珠，垂落易伤锁定十字，每层承伤额外 +20%。',
    duration: 0.54,
    create: function (env) {
      var V = fit(['#1e0747', '#6b21a8', '#a855f7', '#e9d5ff', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, V[4], V[3], V[2]] });
      var t = 0, sent = false;
      function drawHexStar(p, cx, cy, r, rot, c1, c2, a) {
        for (var tri = 0; tri < 2; tri++) {
          var base = rot + tri * (Math.PI / 3);
          for (var k = 0; k < 3; k++) {
            var a0 = base + (k * TAU) / 3, a1 = base + ((k + 1) * TAU) / 3;
            p.line(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, tri === 0 ? c1 : c2, a);
          }
        }
      }
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.05) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'void', badge: '雷印 · 易伤+20%' });
            for (var i = 0; i < 46; i++) {
              var a = R.range(0, TAU), sp = R.range(65, 220) * sK;
              ps.spawn(P.STAR, u.x, u.headY - 12 * sK, Math.cos(a) * sp * 0.55, Math.sin(a) * sp * 0.55, R.range(0.18, 0.36), R.pick([WHITE, V[4], V[3], V[2]]), R.range(0.9, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          drawBaguaArray(p, u.x, u.footY, 24 * sK, 6.5 * sK, t * 5.5, V[2], V[4], fk * 0.9, 6);
          // 垂直向下的易伤标定紫金光束线
          p.beam(u.x, u.headY - 14 * sK, u.x, u.footY, 2.4 * fk * sK, V[2], fk * 0.55);
        },
        draw: function (p) {
          var sc = ease.outBack(clamp(t / 0.14)), fk = 1 - smooth(0.34, 0.54, t);
          var hy = u.headY - 14 * sK, r = 16 * sK * sc;
          p.circle(u.x, hy, r * 0.85, V[0], fk * 0.65);
          p.ring(u.x, hy, r, 2.0 * fk, V[2], fk);
          drawHexStar(p, u.x, hy, r * 0.9, t * 4.5, V[4], V[3], fk);
          drawGlyphIcon(p, u.x, hy, 'thunder', 7 * sK * sc, V[4], WHITE, fk);
          // 3 颗绕印拖尾公转天雷珠
          for (var i = 0; i < 3; i++) {
            var a = t * 9 + (i * TAU) / 3;
            var ox = u.x + Math.cos(a) * (r + 5 * sK), oy = hy + Math.sin(a) * (r * 0.45);
            var tx = u.x + Math.cos(a - 0.5) * (r + 5 * sK), ty = hy + Math.sin(a - 0.5) * (r * 0.45);
            p.beam(tx, ty, ox, oy, 2.0 * fk, V[3], fk * 0.8);
            p.disc(ox, oy, 2.6 * sK, i === 0 ? WHITE : V[4], fk);
          }
          p.glow(u.x, hy, 30 * sK, V[2], 0.48 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var V = fit(['#2e1065', '#9333ea', '#e9d5ff', '#fde047', '#ffffff'], 5);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) {
          drawBaguaArray(p, anc.x, anc.headY - 11, 14, 5, t * 3, V[1], V[3], 0.85, 6);
        },
        draw: function (p, t, anc) {
          var hy = anc.headY - 12;
          drawGlyphIcon(p, anc.x, hy, 'thunder', 5.5, V[3], WHITE, 0.95);
          for (var i = 0; i < 3; i++) {
            var a = t * 5.6 + (i * TAU) / 3;
            var px = anc.x + Math.cos(a) * 14, py = hy + Math.sin(a) * 5;
            p.line(anc.x + Math.cos(a - 0.45) * 14, hy + Math.sin(a - 0.45) * 5, px, py, V[2], 0.78);
            p.circle(px, py, 1.8, i === 0 ? WHITE : V[3], 0.95);
          }
          p.glow(anc.x, hy, 18, V[1], 0.24);
        },
      };
    },
  });

  FX.register({
    id: 'buff.yinguo',
    category: 'tribulation',
    casterIsEnemy: true,
    buffLabel: '因果×5',
    buffKind: 'tribulation',
    name: '渡劫Buff·因果',
    subtitle: '天道因果锁链 · 睁目妖瞳叠暴伤',
    element: 'none',
    elementLabel: '天道因果',
    targetMode: 'self',
    glyph: '因',
    accent: '#a855f7',
    tags: ['四方像素因果铁链', '骤睁天道因果魔眼', '寂灭叠层常驻'],
    desc: '寂灭黑雷 5 秒引导期每秒依敌方负面种数叠加因果（每层 +10% 双攻与暴伤）：四条逐节像素因果锁链牵引劫云，顶空骤睁漆黑紫金因果魔眼！',
    duration: 0.56,
    create: function (env) {
      var V = fit(['#090312', '#3b0764', '#9333ea', '#e879f9', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), u = env.origin, sK = env.isPortrait ? 0.86 : 1.08;
      var anchors = [
        [u.x - 36 * sK, u.headY - 12 * sK],
        [u.x + 36 * sK, u.headY - 12 * sK],
        [u.x - 34 * sK, u.footY + 6 * sK],
        [u.x + 34 * sK, u.footY + 6 * sK],
      ];
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, V[4], V[3], V[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (t < 0.24 && R.chance(0.9)) {
            var a = R.range(0, TAU), d = R.range(26, 52) * sK;
            var px = u.x + Math.cos(a) * d, py = u.y + Math.sin(a) * d;
            ps.spawn(P.STREAK, px, py, (u.x - px) * 7.5, (u.y - py) * 7.5, 0.12, R.pick([WHITE, V[4], V[3]]));
          }
          if (!sent && t >= 0.16) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'void', badge: '因果叠层·双攻/暴伤↑' });
            for (var i = 0; i < 52; i++) {
              var aa = R.range(0, TAU), sp = R.range(65, 220) * sK;
              ps.spawn(P.STAR, u.x, u.y, Math.cos(aa) * sp, Math.sin(aa) * sp, R.range(0.18, 0.38), R.pick([WHITE, V[4], V[3]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          unlight(p, u.x, u.y, 32 * sK * fk, 0.72 * fk);
          // 四条从虚空牵向本体的逐节像素因果铁链
          var pull = ease.outQuad(clamp(t / 0.15));
          for (var i = 0; i < anchors.length; i++) {
            var ax = anchors[i][0], ay = anchors[i][1];
            var ex = ax + (u.x - ax) * pull, ey = ay + (u.y - ay) * pull;
            drawPixelChain(p, ax, ay, ex, ey, (i < 2 ? 4 : -4) * sK, V, fk * 0.92, 5.2 * sK);
          }
          drawBaguaArray(p, u.x, u.y, 28 * sK, 28 * sK, t * 4, V[2], V[3], fk * 0.85, 8);
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          var eyeOpen = ease.outBack(clamp((t - 0.06) / 0.14));
          drawKarmaEye(p, u.x, u.headY - 12 * sK, 16 * sK, 8.5 * sK, eyeOpen, V, fk);
          p.glow(u.x, u.headY - 12 * sK, 28 * sK, V[2], 0.45 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var V = fit(['#090312', '#581c87', '#a855f7', '#e879f9', '#fde047', '#ffffff'], 6);
      return {
        countParticles: function () { return 8; },
        drawBack: function (p, t, anc) {
          var r = Math.max(anc.w, anc.h) * 0.54;
          drawBaguaArray(p, anc.x, anc.y, r, r * 0.86, t * 1.4, V[1], V[2], 0.72, 8);
          drawPixelChain(p, anc.x - anc.w * 0.62, anc.y + 8, anc.x + anc.w * 0.62, anc.y + 8, 6, V, 0.68, 5);
        },
        draw: function (p, t, anc) {
          var blink = 0.78 + 0.22 * Math.sin(t * 2.8);
          drawKarmaEye(p, anc.x, anc.headY - 10, 12, 6.2, blink, V, 0.92);
        },
      };
    },
  });

  FX.register({
    id: 'buff.guiji',
    category: 'tribulation',
    casterIsEnemy: true,
    buffLabel: '归寂(3s)',
    buffKind: 'tribulation',
    isGuiji: true,
    name: '渡劫Buff·归寂',
    subtitle: '通用时间冻结 · 时空裂隙静止钟盘',
    element: 'none',
    elementLabel: '时空归寂',
    targetMode: 'single',
    glyph: '静',
    accent: '#cbd5e1',
    tags: ['六向惨白时空裂隙', '急转骤停大时钟盘', '灰墨定格悬浮晶'],
    desc: '寂灭黑雷赋予 3 秒「归寂」：时空裂出六道惨白碎纹，罗马大时钟盘指针咔哒彻底锁死，单位全部行动与 Buff 时间定格！',
    duration: 0.56,
    create: function (env) {
      var G = fit(['#050608', '#1e293b', '#64748b', '#cbd5e1', '#f8fafc', '#ffffff'], 6);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      // 6 条预生成的惨白锯齿时空裂隙
      var cracks = [];
      for (var c = 0; c < 6; c++) {
        var ca = (c * TAU) / 6 + R.range(-0.18, 0.18), len = R.range(26, 44) * sK;
        cracks.push(zigzag(R, u.x, u.y, u.x + Math.cos(ca) * len, u.y + Math.sin(ca) * len, 0.26, 0.38));
      }
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[4], G[3], G[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.06) {
            sent = true;
            env.hit({ stop: 0.036, targetIds: [u.id], skin: 'black', badge: '归寂 · 时间冻结 3s' });
            for (var i = 0; i < 48; i++) {
              var a = R.range(0, TAU), d = R.range(8, 32) * sK;
              // 极低速悬浮定格墨晶微粒
              ps.spawn(P.STAR, u.x + Math.cos(a) * d, u.y + Math.sin(a) * d * 1.15, Math.cos(a) * 10, Math.sin(a) * 10, R.range(0.3, 0.5), R.pick([WHITE, G[4], G[3]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          unlight(p, u.x, u.y, 44 * sK * fk, 0.88 * fk);
          p.ring(u.x, u.y, (8 + 42 * ease.outExpo(clamp(t / 0.24))) * sK, Math.max(1.2, 4.4 * fk), G[4], fk);
          // 6 条惨白锯齿时空碎裂纹
          for (var i = 0; i < cracks.length; i++) {
            strokeBolt(p, cracks[i], 1.8 * fk * sK, [G[0], G[2], G[4], WHITE], fk * 0.9);
          }
        },
        draw: function (p) {
          var fk = 1 - smooth(0.38, 0.56, t);
          var clockR = 20 * sK * ease.outBack(clamp(t / 0.14));
          // 前 0.16s 指针急速倒转 → 0.16s 瞬间「咔哒」彻底死锁！
          var spin = ease.outExpo(clamp(t / 0.16));
          drawFrozenClock(p, u.x, u.y, clockR, -Math.PI * 0.5 + spin * TAU * 1.25, -Math.PI * 0.5 + spin * 1.1, G, fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var G = fit(['#050608', '#334155', '#94a3b8', '#e2e8f0', '#ffffff'], 5);
      var R = new Rng(env.seed);
      var motes = [];
      for (var i = 0; i < 12; i++) motes.push({ dx: R.range(-0.64, 0.64), dy: R.range(-0.56, 0.56), s: R.chance(0.45) ? 1.5 : 0.95 });
      return {
        countParticles: function () { return motes.length; },
        drawBack: function (p, t, anc) {
          unlight(p, anc.x, anc.y, Math.max(anc.w, anc.h) * 0.72, 0.66);
          // 灰墨冰裂边框与静止光环
          p.ring(anc.x, anc.y, anc.w * 0.68, 1.4, G[3], 0.72);
        },
        draw: function (p, t, anc) {
          // 纹丝不动的精密大时钟盘 + 彻底静止的悬空墨晶
          drawFrozenClock(p, anc.x, anc.headY - 12, 9.5, -0.4, -2.1, G, 0.94);
          for (var i = 0; i < motes.length; i++) {
            var m = motes[i];
            p.circle(anc.x + m.dx * anc.w, anc.y + m.dy * anc.h, m.s, i % 2 ? WHITE : G[3], 0.86);
          }
        },
      };
    },
  });

  // 正式服配表 ID 别名映射（config/game-data/abilities/tribulation_abilities.json）
  if (typeof FX.registerAlias === 'function') {
    FX.registerAlias('ability.tribulation-yimu', 'tribulation.yimu-shenlei');
    FX.registerAlias('ability.tribulation-binghuo', 'tribulation.binghuo-jielei');
    FX.registerAlias('ability.tribulation-jiuxiao', 'tribulation.jiuxiao-tianlei');
    FX.registerAlias('ability.tribulation-dutian', 'tribulation.dutian-shenlei');
    FX.registerAlias('ability.tribulation-jimie', 'tribulation.jimie-heilei');
  }
})(window);
