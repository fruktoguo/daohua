/**
 * 02 · 天雷破 (ability.tianlei-po) · 青木神雷 · 九霄主雷贯顶主目标 + 电浆传导次要目标麻痹 · 0.58s
 *
 * 主体 + 次要波及架构：
 * - 宏大主体（精准锁死 primaryTarget）：施法者指尖引雷冲霄凝出翻滚雷云 → 超粗分叉九霄青白主雷柱垂直贯顶劈中 primaryTarget，
 *   爆出纯白过曝英雄帧、7道利希滕贝格辐射地裂、85+ 等离子与金色双色电火花、翻滚电离烟雾；
 * - 次要目标独立波及小特效：自 primaryTarget 雷爆点窜出高压青黄分叉电链击中 secondaryTargets[0]，
 *   并在次要目标身上独立炸开青黄双色旋转麻痹电笼 + 爆散电星！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng, rng = FX.rng;
  var fit = FX.fit, sparkle = FX.sparkle, flare = FX.flare, band = FX.band;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, crackleBolt = FX.crackleBolt, scorchFloor = FX.scorchFloor;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  var FLICK = [1, 0.88, 0.42, 1.0, 0.62, 0.9, 0.34];
  function fLevel(a) { return a < 0 ? 0 : (FLICK[Math.floor(a * 36)] || 0); }

  FX.register({
    id: 'ability.tianlei-po',
    hotkey: '2',
    name: '天雷破',
    subtitle: '青木神雷 · 贯顶主雷+麻痹电链',
    element: 'wood',
    elementLabel: '青雷',
    targetMode: 'twoEnemies',
    glyph: '雷',
    accent: '#52dfb8',
    tags: ['九霄分叉雷树', '百粒电火花', '麻痹电笼'],
    desc: '指尖引雷冲入高空雷云，九霄主雷贯顶轰碎主目标，高压电链传导波及次要目标并缠绕麻痹电笼。',
    duration: 0.58,
    create: function (env) {
      var C = fit(FX.PAL.thunder, 8);
      var YEL = fit(FX.PAL.gold, 8);
      var R = new Rng(env.seed);
      var origin = env.origin;
      var primary = env.primaryTarget;
      var sec = env.secondaryTargets && env.secondaryTargets.length ? env.secondaryTargets[0] : null;
      var sK = env.isPortrait ? 0.86 : 1.05;

      var cloudX = primary.x;
      var cloudY = Math.max(8, primary.headY - 40 * sK);

      var leadUp = zigzag(R, origin.frontX, origin.y - 6, cloudX, cloudY + 4, 0.24, 0.42);
      var mainBolt = zigzag(R, primary.x + R.range(-10, 10), 2, primary.x, primary.footY - 2, 0.17, 0.8);
      var mainBolt2 = zigzag(R, primary.x + R.range(-8, 8), 2, primary.x, primary.footY - 2, 0.16, 0.65);
      // 伴随主雷的侧翼副电柱增强九霄天劫震撼感
      var sideBoltA = zigzag(R, primary.x - 16 * sK, 4, primary.x - 4 * sK, primary.footY - 2, 0.24, 0.35);
      var sideBoltB = zigzag(R, primary.x + 16 * sK, 4, primary.x + 4 * sK, primary.footY - 2, 0.24, 0.35);
      // 传导向次要目标的高压分叉电链（独立波及小特效）
      var chainBolt = sec ? zigzag(R, primary.x, primary.y - 4, sec.x, sec.y, 0.26, 0.45) : null;

      var cracks = [];
      for (var ci = 0; ci < 7; ci++) {
        var ca = (ci / 7) * TAU + R.range(-0.25, 0.25);
        var len = R.range(22, 42) * sK;
        cracks.push(zigzag(R, primary.x, primary.footY, primary.x + Math.cos(ca) * len, primary.footY + Math.sin(ca) * len * 0.24, 0.26, 0.2));
      }

      var ps = new Particles({ rng: R, ground: function () { return primary.footY; }, sparks: FX.PLASMA_SPARKS });
      var goldPs = new Particles({ rng: R, ground: function () { return primary.footY; }, sparks: ['#ffffff', '#fff29c', '#ffd238', '#ff9224'] });
      var lights = new Lights();

      var T_MAIN = 0.11, T_SEC = 0.18;
      var t = 0, castSent = false, mainHit = false, secHit = false;

      function drawParalyzeCage(p, u, age, f, radiusScale) {
        if (age < 0 || age > 0.38) return;
        var k = 1 - age / 0.38;
        var r = rng(env.seed, (u.x | 0) + 13, f);
        for (var i = 0; i < 4; i++) {
          var a0 = r.range(0, TAU), a1 = a0 + r.range(1.1, 2.4);
          var rx = (13 + 5 * r.next()) * sK * radiusScale, ry = (18 + 6 * r.next()) * sK * radiusScale;
          crackleBolt(p, zigzag(r, u.x + Math.cos(a0) * rx, u.y + Math.sin(a0) * ry, u.x + Math.cos(a1) * rx, u.y + Math.sin(a1) * ry, 0.34, 0.25), k, i % 2 ? YEL : C, 0.45);
        }
        p.glow(u.x, u.y, 28 * sK * radiusScale, C[4], 0.36 * k);
      }

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + goldPs.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: origin.id });
          }
          if (!mainHit && t >= T_MAIN) {
            mainHit = true;
            env.hit({
              stop: 0.04,
              shake: 0.22,
              amp: 5.8,
              targetIds: [primary.id],
              skin: 'shock',
              damage: Math.round(430 + R.range(-20, 48)),
              crit: true,
              badge: '天雷·麻痹',
            });
            lights.add(primary.x, primary.y - 12, 86 * sK, C[4], 1.0, 0.28);
            lights.add(primary.x, primary.footY - 4, 38 * sK, WHITE, 1.0, 0.09);
            // 65 青白等离子火花 + 28 金色麻痹电星 + 16 飞溅碎电屑 + 10 电离烟雾
            for (var i = 0; i < 65; i++) {
              var a = -Math.PI / 2 + R.range(-1.45, 1.45), sp = R.range(120, 380) * sK;
              ps.spawn(P.SPARK, primary.x + R.range(-5, 5), primary.footY - R.range(1, 14), Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.15, 0.36));
            }
            for (var g = 0; g < 28; g++) {
              var ag = R.range(0, TAU), spg = R.range(90, 290) * sK;
              goldPs.spawn(P.SPARK, primary.x + R.range(-6, 6), primary.y + R.range(-10, 6), Math.cos(ag) * spg, Math.sin(ag) * spg - 40, R.range(0.15, 0.34));
            }
            for (var m = 0; m < 16; m++) {
              ps.spawn(P.STAR, primary.x + R.range(-24, 24) * sK, primary.y + R.range(-24, 16) * sK, R.range(-35, 35), -R.range(12, 45), R.range(0.16, 0.34), R.pick([WHITE, C[6], YEL[5]]), R.range(1.0, 2.3));
            }
            for (var s = 0; s < 10; s++) {
              ps.spawn(P.SMOKE, primary.x + R.range(-10, 10), primary.footY - 4, R.range(-45, 45), -R.range(20, 52), R.range(0.22, 0.38), hex('#4c6b6d'), R.range(3, 5.5) * sK);
            }
          }
          if (sec && !secHit && t >= T_SEC) {
            secHit = true;
            env.hit({
              shake: 0.14,
              amp: 3.4,
              targetIds: [sec.id],
              skin: 'shock',
              damage: Math.round(285 + R.range(-18, 32)),
              badge: '连锁麻痹',
            });
            lights.add(sec.x, sec.y, 48 * sK, C[5], 0.85, 0.22);
            lights.add(sec.x, sec.y, 22 * sK, WHITE, 0.85, 0.08);
            for (var si = 0; si < 24; si++) {
              var as = R.range(0, TAU), sps = R.range(80, 240) * sK;
              (si % 3 === 0 ? goldPs : ps).spawn(P.SPARK, sec.x, sec.y, Math.cos(as) * sps, Math.sin(as) * sps - 30, R.range(0.14, 0.3));
            }
            for (var sm = 0; sm < 8; sm++) {
              ps.spawn(P.STAR, sec.x + R.range(-14, 14) * sK, sec.y + R.range(-16, 12) * sK, R.range(-20, 20), -R.range(10, 30), R.range(0.16, 0.3), R.pick([WHITE, C[6], YEL[5]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
          goldPs.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.03 && t < 0.48) {
            var ck = smooth(0.03, 0.1, t) * (1 - smooth(0.32, 0.48, t));
            for (var ci = -3; ci <= 3; ci++) {
              p.disc(cloudX + ci * 13 * sK, cloudY + Math.abs(ci) * 2.2, (16 - Math.abs(ci) * 2.2) * sK, hex('#0f262c'), 0.78 * ck);
            }
            p.glow(cloudX, cloudY + 4, 42 * sK, C[4], 0.48 * ck);
          }
          if (t < 0.36) {
            var sk = t < T_MAIN ? clamp(t / T_MAIN) : 1 - clamp((t - T_MAIN) / 0.25);
            band(p, primary.x, primary.footY, 26 * sK, 0.22, 2.6, sk, C, function (g) { return Math.sin(g) < 0; }, t >= T_MAIN && t < T_MAIN + 0.06);
          }
          if (t >= T_MAIN) {
            var fade = 1 - smooth(0.36, 0.56, t);
            scorchFloor(p, primary.x, primary.footY, 18 * sK, 1 - clamp((t - T_MAIN) / 0.38), fade);
            for (var k = 0; k < cracks.length; k++) {
              crackleBolt(p, cracks[k], (1 - clamp((t - T_MAIN) / 0.34)) * fade, C, 0.32, fade);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var f = Math.floor(t * 38);
          if (t < 0.18) {
            var upK = t < 0.09 ? clamp(t / 0.065) : 1 - clamp((t - 0.09) / 0.09);
            crackleBolt(p, leadUp, upK, C, 0.55);
            sparkle(p, origin.frontX, origin.y - 6, 7 * sK * upK, WHITE, C[5], 0.75 * upK);
          }
          if (t < 0.36) {
            var sk = t < T_MAIN ? clamp(t / T_MAIN) : 1 - clamp((t - T_MAIN) / 0.25);
            band(p, primary.x, primary.footY, 26 * sK, 0.22, 2.6, sk, C, function (g) { return Math.sin(g) >= 0; }, t >= T_MAIN && t < T_MAIN + 0.06);
          }
          // 主目标九霄主雷柱 + 侧翼副电柱
          if (t >= T_MAIN && t < 0.4) {
            var ma = t - T_MAIN;
            var mk = fLevel(ma) * (1 - smooth(0.18, 0.29, ma));
            if (mk > 0.04) {
              var hero = ma < 0.042;
              strokeBolt(p, ma < 0.1 ? mainBolt : mainBolt2, mk, C, 1.8 * sK, { hero: hero, core: hero ? 1.8 : 1.05 });
              crackleBolt(p, sideBoltA, mk * 0.85, C, 0.4);
              crackleBolt(p, sideBoltB, mk * 0.85, YEL, 0.4);
              if (hero) {
                p.circle(primary.x, primary.footY - 3, 13 * sK, WHITE);
                flare(p, primary.x, primary.y, 34 * sK, 1, C);
              }
            }
          }
          // 次要目标独立波及：高压传导链 + 局部爆闪与麻痹电笼
          if (sec && t >= T_SEC && t < 0.46) {
            var sa = t - T_SEC;
            var sk2 = fLevel(sa) * (1 - smooth(0.14, 0.28, sa));
            if (sk2 > 0.04) {
              strokeBolt(p, chainBolt, sk2, YEL, 1.15 * sK, { hero: sa < 0.032 });
              if (sa < 0.08) flare(p, sec.x, sec.y, 22 * sK * (1 - sa / 0.08), 1 - sa / 0.08, C);
            }
          }
          if (t >= T_MAIN + 0.04) drawParalyzeCage(p, primary, t - (T_MAIN + 0.04), f, 1.05);
          if (sec && t >= T_SEC + 0.03) drawParalyzeCage(p, sec, t - (T_SEC + 0.03), f + 9, 0.92);

          ps.draw(p, 'front');
          goldPs.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
