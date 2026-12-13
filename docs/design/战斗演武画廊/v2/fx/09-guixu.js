/**
 * 09 · 归虚 (ability.guixu) · 虚空符法 · 八方神符内敛 + 吞光虚空奇点 + 六角棱光神盾 · 0.58s
 *
 * 高密炫酷升级版（粒子丰度提升至 100+）：
 * - 施法者自身脚下逆转双层幽紫虚空阵，八方（4主4副）发光像素紫金符箓拖尾 + 50 股星丝极速旋入丹田；
 * - 心口凝出带三旋臂紫雾、爱因斯坦引力环与 unlight 纯黑吞光核的极致高对比奇点；
 * - 奇点骤然反展为旋转六边形符文棱光护盾球 + 高频紫电环 + 爆散漫天紫白星屑！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, unlight = FX.unlight, halo = FX.halo, ringFast = FX.ringFast, ringLight = FX.ringLight;
  var band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  function drawTalisman(p, x, y, scaleVal, C, alpha) {
    var hw = Math.max(1.8, 2.8 * scaleVal), hh = Math.max(3.2, 5.4 * scaleVal);
    var edgeT = Math.max(0.65, 0.9 * (p.invRes || 1));
    p.shade(x - hw, y - hh, x + hw, y + hh, function (lx, ly, out) {
      var dx = Math.abs(lx - x), dy = Math.abs(ly - y);
      if (dx > hw || dy > hh) return;
      var border = dx > hw - edgeT || dy > hh - edgeT;
      var rune = !border && (Math.abs(lx - x) < 0.65 || ((Math.floor((ly - (y - hh)) * 0.85) & 1) === 1 && dx < hw * 0.65));
      out.c = border ? C[7] : rune ? WHITE : C[4];
      out.a = alpha;
    });
    p.glow(x, y, 9 * scaleVal, C[5], 0.62 * alpha);
  }

  function drawHexShield(p, cx, cy, r, rot, c, alpha) {
    var pts = [];
    for (var i = 0; i < 6; i++) {
      var a = rot + (i * TAU) / 6;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    for (var j = 0; j < 6; j++) {
      var aPt = pts[j], bPt = pts[(j + 1) % 6];
      p.line(aPt[0], aPt[1], bPt[0], bPt[1], c, alpha);
    }
  }

  FX.register({
    id: 'ability.guixu',
    hotkey: '9',
    name: '归虚',
    subtitle: '虚空符法 · 八方敛符神盾',
    element: 'none',
    elementLabel: '虚空符',
    targetMode: 'self',
    glyph: '虚',
    accent: '#a78bfa',
    tags: ['八方紫符内敛', '吞光黑奇点', '六角棱光神盾'],
    desc: '八方发光紫符与星流瞬息旋入施法者自身凝成吞光奇点，骤然展开幽紫六角棱光归虚神盾。',
    duration: 0.58,
    create: function (env) {
      var C = fit(FX.PAL.void, 8);
      var R = new Rng(env.seed);
      var u = env.primaryTarget || env.origin;
      var sK = env.isPortrait ? 0.88 : 1.1;
      var cx = u.x, cy = u.y, footY = u.footY;

      var ps = new Particles({ rng: R, ground: function () { return footY; }, sparks: [WHITE, C[7], C[5], C[3]] });
      var lights = new Lights();

      // 八方符箓（4大主符 + 4小副符）
      var talis = [];
      for (var i = 0; i < 8; i++) {
        talis.push({
          ang0: (i * TAU) / 8 + Math.PI / 8,
          r0: (i % 2 === 0 ? 50 : 38) * sK,
          big: i % 2 === 0,
        });
      }

      var T_CONVERGE = 0.19, T_SHIELD = 0.33;
      var t = 0, castSent = false, converged = false, shielded = false;

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) {
            castSent = true;
            env.hit({ casterAction: 'cast', casterId: u.id });
          }
          if (t < T_CONVERGE) {
            for (var k = 0; k < 3; k++) {
              var a = R.range(0, TAU), D = R.range(24, 54) * sK;
              var px = cx + Math.cos(a) * D, py = cy + Math.sin(a) * D;
              var l = Math.hypot(cx - px, cy - py) || 1, v = l * 10;
              ps.spawn(P.STREAK, px, py, ((cx - px) / l) * v, ((cy - py) / l) * v, 0.095, R.pick([WHITE, C[7], C[5]]));
            }
          }
          if (!converged && t >= T_CONVERGE) {
            converged = true;
            lights.add(cx, cy, 56 * sK, C[5], 0.95, 0.2);
          }
          if (!shielded && t >= T_SHIELD) {
            shielded = true;
            env.hit({
              stop: 0.028,
              shake: 0.14,
              amp: 3.0,
              targetIds: [u.id],
              skin: 'void',
              heal: Math.round(380 + R.range(-20, 45)),
              badge: '归虚护盾',
            });
            lights.add(cx, cy, 74 * sK, C[5], 1.0, 0.26);
            lights.add(cx, cy, 32 * sK, WHITE, 0.95, 0.09);
            // 48 颗紫白星屑与火花 + 20 颗星芒爆散
            for (var i = 0; i < 48; i++) {
              var aa = R.range(0, TAU), sp = R.range(80, 260) * sK;
              ps.spawn(i % 2 ? P.SPARK : P.MOTE, cx, cy, Math.cos(aa) * sp, Math.sin(aa) * sp, R.range(0.14, 0.28), R.pick([WHITE, C[7], C[5]]), R.range(0.8, 1.4));
            }
            for (var st = 0; st < 18; st++) {
              var ast = R.range(0, TAU), rst = R.range(18, 36) * sK;
              ps.spawn(P.STAR, cx + Math.cos(ast) * rst, cy + Math.sin(ast) * rst, Math.cos(ast) * 28, Math.sin(ast) * 28 - 10, R.range(0.16, 0.28), R.pick([WHITE, C[7], C[6]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
          lights.update(dt);
        },
        drawBack: function (p) {
          var fk = smooth(0, 0.07, t) * (1 - smooth(0.4, 0.56, t));
          if (fk > 0.01) {
            band(p, cx, footY, 32 * sK, 0.24, 3.8, fk, C.slice(2), function (g) { return Math.sin(g) < 0; }, t > T_SHIELD && t < T_SHIELD + 0.06);
            p.glow(cx, footY, 42 * sK, C[4], 0.5 * fk);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = smooth(0, 0.07, t) * (1 - smooth(0.4, 0.56, t));
          if (fk > 0.01) {
            band(p, cx, footY, 32 * sK, 0.24, 3.8, fk, C.slice(2), function (g) { return Math.sin(g) >= 0; }, t > T_SHIELD && t < T_SHIELD + 0.06);
          }

          // 1. 八方发光紫符带弧尾高速内敛入丹田
          if (t < T_CONVERGE + 0.02) {
            var uT = clamp(t / T_CONVERGE), eT = ease.inQuad(uT);
            for (var i = 0; i < talis.length; i++) {
              var tl = talis[i], ang = tl.ang0 - uT * 2.4;
              var rr = tl.r0 * (1 - eT);
              var tx = cx + Math.cos(ang) * rr, ty = cy + Math.sin(ang) * rr * 0.82;
              var uP = Math.max(0, uT - 0.2), angP = tl.ang0 - uP * 2.4, rrP = tl.r0 * (1 - ease.inQuad(uP));
              var px = cx + Math.cos(angP) * rrP, py = cy + Math.sin(angP) * rrP * 0.82;
              p.beam(px, py, tx, ty, (tl.big ? 2.8 : 1.8) * sK, function (bu, bv) { return bv < 0.5 ? WHITE : C[5]; }, 0.9);
              drawTalisman(p, tx, ty, (tl.big ? 1.05 : 0.72) * (1 - 0.4 * uT) * sK, C, 1);
            }
          }

          // 2. 吞光纯黑奇点 + 三旋臂螺旋亮丝 + 爱因斯坦透镜环
          if (t >= T_CONVERGE - 0.02 && t < T_SHIELD + 0.02) {
            var qu = clamp((t - (T_CONVERGE - 0.02)) / (T_SHIELD - T_CONVERGE + 0.04));
            var rOrb = (11 * Math.sin(qu * Math.PI * 0.85) + 3.5) * sK;
            halo(p, cx, cy, rOrb - 0.5, rOrb + 24 * sK, C[5], 0.82);
            ringFast(p, cx, cy, rOrb + 5 * sK, 1.8, C[6], 0.95);
            // 三旋臂内卷流光丝
            for (var arm = 0; arm < 3; arm++) {
              var baseA = (arm * TAU) / 3 + t * 14;
              for (var k = 0; k < 10; k++) {
                var f = k / 10, rrA = rOrb + (1 - f) * 20 * sK, aa = baseA + f * 2.2;
                p.dot(cx + Math.cos(aa) * rrA, cy + Math.sin(aa) * rrA, f > 0.6 ? WHITE : C[6], 0.9);
              }
            }
            p.circle(cx, cy, rOrb, C[0]);
            ringFast(p, cx, cy, rOrb + 0.8, 1.5, WHITE, 1);
            unlight(p, cx - rOrb, cy - rOrb, cx + rOrb, cy + rOrb, function (x, y) {
              return (x - cx) * (x - cx) + (y - cy) * (y - cy) < (rOrb - 0.6) * (rOrb - 0.6);
            });
          }

          // 3. 奇点反展为多层六角符文棱光神盾 + 八芒星耀
          if (t >= T_SHIELD) {
            var su = clamp((t - T_SHIELD) / 0.25), sf = 1 - smooth(0.45, 1, su);
            var rShield = (10 + 25 * ease.outBack(clamp(su / 0.36), 1.6)) * sK;
            p.disc(cx, cy, rShield, C[3], 0.3 * sf);
            ringFast(p, cx, cy, rShield, 2.6, su < 0.25 ? WHITE : C[6], sf);
            ringFast(p, cx, cy, rShield - 4 * sK, 1.4, C[5], sf * 0.85);
            drawHexShield(p, cx, cy, rShield * 0.94, t * 4.5, su < 0.22 ? WHITE : C[7], sf * 0.95);
            drawHexShield(p, cx, cy, rShield * 0.72, -t * 3.8, C[5], sf * 0.8);
            ringLight(p, cx, cy, rShield, 9 * sK, C[5], 0.72 * sf);
            for (var gi = 0; gi < 6; gi++) {
              var ga = (gi * TAU) / 6 + t * 4.5;
              sparkle(p, cx + Math.cos(ga) * rShield, cy + Math.sin(ga) * rShield, 4.5 * sK * sf, WHITE, C[6], 0.65 * sf);
            }
            if (su < 0.45) flare(p, cx, cy, 32 * sK * (1 - su / 0.45), 1 - su / 0.45, C);
          }

          ps.draw(p, 'front');
          lights.draw(p);
        },
      };
    },
  });
})(window);
