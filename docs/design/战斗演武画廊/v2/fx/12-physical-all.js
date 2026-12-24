/**
 * 12 · 外功绝学全集 · S 级像素体渲染逐招重铸版（12 招，全员 <= 0.60s，零简陋直线）
 * 连环 · 嘲讽 · 碎罡 · 斩玉 · 踏云 · 瞬闪 · 破军 · 罡气护体 · 迸裂 · 天罡断岳 · 惊鸿 · 负岳
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, Bits = FX.Bits, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle, floorCrack = FX.floorCrack;
  var stoneShape = FX.stoneShape, drawRock = FX.drawRock, drawSpike = FX.drawSpike, spikeLook = FX.spikeLook;
  var drawBaguaArray = FX.drawBaguaArray, flameTongue = FX.flameTongue, zigzag = FX.zigzag, strokeBolt = FX.strokeBolt;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, noise = FX.noise, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex, mix = FX.mix;

  // 高性能弯月剑弧着色器（平方半径剪枝 + 立体色带过渡 + 沿弧微光）
  function drawCrescentArc(p, cx, cy, Rx, Ry, rot, a0, a1, W, head, tail, ramp, glowCol) {
    if (tail >= 1 || head <= tail) return;
    var span = a1 - a0, dir = Math.sign(span) || 1;
    var ta = a0 + span * tail, L = Math.abs(span * (head - tail));
    if (L < 0.03) return;
    var c = Math.cos(rot), sn = Math.sin(rot), n = ramp.length;
    var invRx = 1 / Math.max(1, Rx), invRy = 1 / Math.max(1, Ry);
    var normW = W / Math.max(1, Math.min(Rx, Ry));
    var rMax2 = Math.pow(1 + 0.5 * invRx, 2), rMin2 = Math.pow(Math.max(0.05, 1 - normW * 1.18), 2);
    var Bx = Rx + W + 2, By = Ry + W + 2;
    p.shade(cx - Bx, cy - By, cx + Bx, cy + By, function (x, y, out) {
      var dx = x - cx, dy = y - cy;
      var lx = (dx * c + dy * sn) * invRx, ly = (-dx * sn + dy * c) * invRy;
      var r2 = lx * lx + ly * ly;
      if (r2 > rMax2 || r2 < rMin2) return;
      var u = (dir * (Math.atan2(ly, lx) - ta)) % TAU;
      if (u < 0) u += TAU;
      if (u > L) return;
      var v = u / L;
      var w = normW * Math.pow(Math.sin(Math.PI * Math.pow(v, 1.65)), 0.54);
      if (w < 0.008) return;
      var q = (1 - Math.sqrt(r2)) / w;
      if (q < 0 || q > 1) return;
      var ci = q < 0.28 && tail < 0.5 ? 0 : Math.round(q * (n - 1) * 0.78 + tail * 1.8 - v * 0.65 + 0.2);
      out.c = ramp[n - 1 - clamp(ci, 0, n - 1)];
      out.a = Math.min(1, v / 0.25) * (1 - tail * 0.72);
    });
    if (glowCol) {
      for (var s = 0; s <= L; s += 0.38) {
        var aa = ta + dir * s;
        var elx = Math.cos(aa) * (Rx - W * 0.35), ely = Math.sin(aa) * (Ry - W * 0.35);
        p.glow(cx + elx * c - ely * sn, cy + elx * sn + ely * c, 8 + W * 0.6, glowCol, 0.3 * (1 - tail));
      }
    }
  }

  // 绘制实体带剑格、血槽与尖锋的像素飞剑/巨刃（双面多边形体渲染，4× 高密刀锋锐利）
  function drawPixelSword(p, hx, hy, ux, uy, len, halfW, ramp, alpha) {
    if (alpha <= 0.02 || len < 4) return;
    var nx = -uy, ny = ux;
    var tailX = hx - ux * len, tailY = hy - uy * len;
    var guardX = tailX + ux * len * 0.2, guardY = tailY + uy * len * 0.2;
    var shoulderX = guardX + (hx - guardX) * 0.78, shoulderY = guardY + (hy - guardY) * 0.78;
    var n = ramp.length;
    var wBase = halfW * 0.85, wMid = halfW;
    // 左亮面剑刃多边形 + 右暗面剑刃多边形
    p.poly([
      [guardX, guardY],
      [guardX - nx * wBase, guardY - ny * wBase],
      [shoulderX - nx * wMid, shoulderY - ny * wMid],
      [hx, hy],
    ], ramp[n - 2] || WHITE, alpha);
    p.poly([
      [guardX, guardY],
      [hx, hy],
      [shoulderX + nx * wMid, shoulderY + ny * wMid],
      [guardX + nx * wBase, guardY + ny * wBase],
    ], ramp[Math.max(0, n - 4)], alpha);
    // 剑脊高光血槽
    p.line(guardX, guardY, hx, hy, WHITE, alpha);
    // 十字剑格与剑柄尾光
    var gw = halfW * 2.5;
    p.beam(guardX - nx * gw, guardY - ny * gw, guardX + nx * gw, guardY + ny * gw, Math.max(1.5, halfW * 0.7), ramp[n - 1], alpha);
    p.beam(tailX, tailY, guardX, guardY, Math.max(1.4, halfW * 0.6), ramp[Math.max(0, n - 5)], alpha);
  }

  // 绘制实心刻面玄铜古钟（p.shade 高密 4× 超采样，用于嘲讽）
  function drawBronzeBell(p, cx, footY, w, h, C, alpha, hitFlash) {
    if (alpha <= 0.02) return;
    var invH = 1 / Math.max(1, h);
    p.shade(cx - w - 1, footY - h - 1, cx + w + 1, footY + 1, function (px, py, out) {
      var v = (footY - py) * invH; // 0=钟口 1=钟顶
      if (v < 0 || v > 1) return;
      // 钟体上敛下张喇叭钟口轮廓
      var half = w * (v > 0.86 ? (0.45 * Math.sqrt(Math.max(0, 1 - Math.pow((v - 0.86) / 0.14, 2)))) : (0.98 - 0.52 * Math.pow(v, 0.85) + (v < 0.14 ? (0.14 - v) * 0.9 : 0)));
      if (half < 1) return;
      var dx = px - cx, adx = Math.abs(dx);
      if (adx > half) return;
      var nx = dx / half;
      var col;
      if (hitFlash) col = WHITE;
      else if (adx > half - 1.4 || v < 0.08 || Math.abs(v - 0.25) < 0.04 || Math.abs(v - 0.62) < 0.04) col = C[6]; // 金箍边纹
      else if (Math.abs(nx) < 0.16 && v > 0.28 && v < 0.58) col = C[5]; // 正面古篆竖铭
      else col = nx < -0.2 ? C[5] : nx < 0.25 ? C[3] : C[2];
      out.c = col;
      out.a = alpha * (0.48 + 0.48 * (adx / half));
    });
    // 钟顶蒲牢钮环
    p.ring(cx, footY - h - 3, 4.5, 1.8, C[6], alpha);
  }

  // 绘制实体多边形晶块/碎甲片（带亮暗棱面）
  function drawCrystalShard(p, x, y, s, ang, colBright, colMid, colDark, alpha) {
    var c = Math.cos(ang), sn = Math.sin(ang);
    var p0x = x + c * s * 1.4, p0y = y + sn * s * 1.4;
    var p1x = x - sn * s * 0.7, p1y = y + c * s * 0.7;
    var p2x = x - c * s * 1.2, p2y = y - sn * s * 1.2;
    var p3x = x + sn * s * 0.7, p3y = y - c * s * 0.7;
    p.line(p0x, p0y, p1x, p1y, WHITE, alpha);
    p.line(p1x, p1y, p2x, p2y, colMid, alpha);
    p.line(p2x, p2y, p3x, p3y, colDark, alpha);
    p.line(p3x, p3y, p0x, p0y, colBright, alpha);
    p.dot(x, y, colBright, alpha);
  }

  // =========================================================================
  // 1. 连环（烈火剑诀 · 三重巨幅赤金烈焰弯月剑弧连环劈斩）
  // =========================================================================
  FX.register({
    id: 'ability.chain-strike',
    category: 'physical',
    name: '连环',
    subtitle: '烈火剑诀 · 三重烈焰弯月连斩',
    element: 'fire',
    elementLabel: '烈火剑',
    targetMode: 'single',
    glyph: '连',
    accent: '#ff7b47',
    tags: ['三重烈焰弯月弧', '残焰火球爆散', '140弹跳火星'],
    desc: '剑势连绵环环相扣：三道不同角度的赤金烈焰弯月剑弧（斜劈→逆撩→横斩开山）急如骤雨连斩主目标！',
    duration: 0.56,
    create: function (env) {
      var F = fit(env.bladeCount === 2 ? FX.PAL.water : env.bladeCount === 5 ? FX.PAL.gold : FX.PAL.explosion, 8);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.88 : 1.12;
      var arcs = [
        { t0: 0.05, rot: dir > 0 ? -0.55 : 0.55, a0: dir > 0 ? -2.2 : -0.94, a1: dir > 0 ? 1.0 : -4.14, rx: 32 * sK, ry: 22 * sK, w: 11 * sK, hit: false },
        { t0: 0.165, rot: dir > 0 ? 0.52 : -0.52, a0: dir > 0 ? 1.05 : -4.19, a1: dir > 0 ? -2.15 : -0.99, rx: 35 * sK, ry: 23 * sK, w: 12 * sK, hit: false },
        { t0: 0.28, rot: 0.04, a0: dir > 0 ? -2.35 : -0.79, a1: dir > 0 ? 1.25 : -4.39, rx: 44 * sK, ry: 26 * sK, w: 15 * sK, hit: false, heavy: true },
      ];
      // 保持末刀与地面冲击同步，前几刀交替变向。
      if (env.bladeCount === 2) arcs.splice(1, 1);
      if (env.bladeCount === 5) {
        arcs[1].t0 = 0.105;
        arcs.splice(2, 0, Object.assign({}, arcs[0], { t0: 0.16, rot: -dir }),
          Object.assign({}, arcs[1], { t0: 0.215, rot: dir }));
      }
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, castSent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!castSent && t >= 0.01) { castSent = true; env.hit({ casterAction: 'attack', casterId: o.id }); }
          for (var i = 0; i < arcs.length; i++) {
            var ar = arcs[i];
            if (!ar.hit && t >= ar.t0 + 0.03) {
              ar.hit = true;
              env.hit({ stop: ar.heavy ? 0.034 : 0.018, shake: ar.heavy ? 0.2 : 0.1, amp: ar.heavy ? 5.2 : 3.0, targetIds: [u.id], skin: 'burn', damage: Math.round(185 + i * 55 + R.range(-12, 20)), crit: !!ar.heavy, badge: '连环·第' + (i + 1) + '斩' });
              lights.add(u.x, u.y, (ar.heavy ? 76 : 52) * sK, F[4], 0.92, 0.2);
              for (var k = 0; k < (ar.heavy ? 54 : 30); k++) {
                var a = (dir > 0 ? 0 : Math.PI) + R.range(-1.5, 1.5), sp = R.range(120, 400) * sK;
                ps.spawn(P.SPARK, u.x + R.range(-6, 6), u.y + R.range(-10, 10), Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.14, 0.34));
              }
              for (var f = 0; f < (ar.heavy ? 9 : 4); f++) {
                ps.spawn(P.FIRE, u.x + R.range(-12, 12), u.y + R.range(-12, 10), R.range(-85, 85), -R.range(40, 120), R.range(0.14, 0.28), 0, R.range(2.6, 5.0) * sK, 0, PF.SMOKES);
              }
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.28) {
            var u2 = clamp((t - 0.28) / 0.26), fk = 1 - u2;
            band(p, u.x, u.footY, (10 + 38 * ease.outCubic(u2)) * sK, 0.22, 4.8 * fk, fk, F, function (g) { return Math.sin(g) < 0; }, u2 < 0.25);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.1) p.glowLine(o.frontX, o.y, u.x, u.y, 10 * sK, F[4], 0.55 * (1 - t / 0.1));
          for (var i = 0; i < arcs.length; i++) {
            var ar = arcs[i], age = t - ar.t0;
            if (age < 0 || age > 0.26) continue;
            var su = age / 0.26;
            var head = ease.outExpo(clamp(su / 0.24)), tail = smooth(0.28, 1.0, su);
            var cx = u.x - dir * ar.rx * 0.38, cy = u.y + (i - (arcs.length - 1) / 2) * 4 * sK;
            drawCrescentArc(p, cx, cy, ar.rx, ar.ry, ar.rot, ar.a0, ar.a1, ar.w, head, tail, F, F[4]);
            if (age >= 0.02 && age < 0.15) flare(p, u.x, u.y, (ar.heavy ? 36 : 22) * sK * (1 - (age - 0.02) / 0.13), 1 - (age - 0.02) / 0.13, F);
          }
          if (t >= 0.28) {
            var u2 = clamp((t - 0.28) / 0.26), fk = 1 - u2;
            band(p, u.x, u.footY, (10 + 38 * ease.outCubic(u2)) * sK, 0.22, 4.8 * fk, fk, F, function (g) { return Math.sin(g) >= 0; }, u2 < 0.25);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 2. 嘲讽（实心刻面玄铜镇岳巨钟罩体 + 震地金裂 + 四野声波环）
  // =========================================================================
  FX.register({
    id: 'ability.taunt',
    category: 'physical',
    name: '嘲讽',
    subtitle: '体修战吼 · 玄铜镇岳巨钟罩体',
    element: 'none',
    elementLabel: '玄铜金钟',
    targetMode: 'self',
    glyph: '嘲',
    accent: '#eab308',
    tags: ['实心玄铜古钟', '三重震慑声波', '百粒金尘裂地'],
    desc: '怒喝惊四野引敌向吾身：一座刻满古篆的玄铜镇岳巨钟轰然罩落施法者周身，震出三重撼天声波！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#211404', '#5c3a0d', '#966216', '#ca8a04', '#eab308', '#fde047', '#fff8d6', '#ffffff'], 8);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var cracks = [floorCrack(R, -1, 34 * sK), floorCrack(R, 1, 36 * sK)];
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[6], G[5], G[3]] });
      var lights = new Lights(), t = 0, landed = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!landed && t >= 0.11) {
            landed = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.032, shake: 0.24, amp: 5.4, targetIds: [o.id], skin: 'gold', badge: '嘲讽 · 镇岳金钟' });
            lights.add(o.x, o.y, 82 * sK, G[4], 0.92, 0.32);
            for (var i = 0; i < 82; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 340) * sK;
              ps.spawn(i % 4 === 0 ? P.STAR : P.SPARK, o.x + R.range(-14, 14) * sK, o.footY - R.range(2, 20), Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.16, 0.38), R.pick([WHITE, G[6], G[5]]), R.range(1.0, 2.2));
            }
            for (var d = 0; d < 16; d++) {
              var sd = R.sign();
              ps.spawn(P.SMOKE, o.x + sd * R.range(6, 18) * sK, o.footY - 2, sd * R.range(55, 160) * sK, -R.range(8, 28), R.range(0.22, 0.38), G[2], R.range(3.5, 6.2) * sK, 0, PF.BIG);
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.11) {
            var age = t - 0.11, u = clamp(age / 0.42), fk = 1 - u;
            drawBaguaArray(p, o.x, o.footY, (22 + 34 * ease.outCubic(u)) * sK, (7 + 8 * ease.outCubic(u)) * sK, t * 4, G[3], G[6], fk, 8);
            for (var ci = 0; ci < cracks.length; ci++) {
              for (var k = 1; k < cracks[ci].length; k++) p.line(o.x + cracks[ci][k - 1][0], o.footY + cracks[ci][k - 1][1], o.x + cracks[ci][k][0], o.footY + cracks[ci][k][1], age < 0.14 ? WHITE : G[5], fk);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 玄铜古钟自天轰然砸落并震颤回响
          var dropU = ease.inQuad(clamp(t / 0.11));
          var bellY = o.footY - (1 - dropU) * 44 * sK;
          var bellFade = t < 0.11 ? smooth(0, 0.08, t) : 1 - smooth(0.32, 0.56, t);
          var vib = t >= 0.11 ? Math.sin((t - 0.11) * 55) * 2.5 * bellFade : 0;
          drawBronzeBell(p, o.x + vib, bellY, 26 * sK, 48 * sK, G, bellFade * 0.95, t >= 0.11 && t < 0.155);
          if (t >= 0.11) {
            var age = t - 0.11;
            for (var r = 0; r < 3; r++) {
              var ru = clamp((age - r * 0.07) / 0.34);
              if (ru > 0 && ru < 1) {
                p.ring(o.x, o.y, (14 + 58 * ease.outCubic(ru)) * sK, Math.max(1.4, 4.8 * (1 - ru)), ru < 0.24 ? WHITE : G[5], 1 - ru);
              }
            }
            if (age < 0.16) flare(p, o.x, o.y, 38 * sK * (1 - age / 0.16), 1 - age / 0.16, G);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 3. 碎罡（三柄实体煞刃归体 + 26 块护甲崩片 + 煞焰/罡锋双旋涡）
  // =========================================================================
  FX.register({
    id: 'ability.sui-gang',
    category: 'physical',
    name: '碎罡',
    subtitle: '刀体秘技 · 悬刃碎甲化煞三重罡锋',
    element: 'none',
    elementLabel: '煞气罡锋',
    targetMode: 'self',
    glyph: '罡',
    accent: '#f43f5e',
    tags: ['三柄实体血刃归体', '26块护甲崩碎片', '煞焰罡锋三环'],
    desc: '碎甲化煞舍身撼岳：三柄带格血刃自天归体，轰然震碎金色护甲片并燃起猩红煞焰与银白罡锋！',
    duration: 0.58,
    create: function (env) {
      var RED = fit(['#2e0510', '#881337', '#e11d48', '#fb7185', '#fde047', '#ffffff'], 6);
      var G = fit(FX.PAL.gold, 6);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, RED[4], RED[3], RED[2]] });
      var shards = new Bits({ ground: function () { return o.footY; } });
      var lights = new Lights(), t = 0, boom = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + shards.list.length; },
        update: function (dt) {
          t += dt;
          if (!boom && t >= 0.16) {
            boom = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.034, shake: 0.24, amp: 5.2, targetIds: [o.id], skin: 'burn', badge: '碎罡·煞力·罡锋' });
            lights.add(o.x, o.y, 84 * sK, RED[2], 0.96, 0.32);
            // 26 块崩裂旋转金色护甲碎片 + 86 颗猩红火星 + 16 团煞火
            for (var s = 0; s < 26; s++) {
              var a = R.range(0, TAU), sp = R.range(120, 320) * sK;
              shards.add({ kind: B.CHUNK, x: o.x + R.range(-10, 10), y: o.y + R.range(-12, 10), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 70, g: 1.0, drag: 0.4, bounce: 0.35, life: R.range(0.26, 0.42), a: R.range(0, TAU), va: R.range(-20, 20), s: R.range(2.2, 4.2) * sK });
            }
            for (var i = 0; i < 86; i++) {
              var aa = R.range(0, TAU), sp2 = R.range(100, 360) * sK;
              ps.spawn(P.SPARK, o.x, o.y, Math.cos(aa) * sp2, Math.sin(aa) * sp2 - 55, R.range(0.16, 0.38));
            }
            for (var f = 0; f < 16; f++) {
              ps.spawn(P.FIRE, o.x + R.range(-14, 14) * sK, o.footY - R.range(2, 16), R.range(-55, 55), -R.range(60, 155) * sK, R.range(0.16, 0.32), 0, R.range(3.2, 5.8) * sK, 0, PF.SMOKES);
            }
          }
          shards.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.16) {
            var age = t - 0.16, u = clamp(age / 0.4), fk = 1 - u;
            band(p, o.x, o.footY, (12 + 44 * ease.outCubic(u)) * sK, 0.22, 5.6 * fk, fk, RED, function (g) { return Math.sin(g) < 0; }, u < 0.22);
            drawBaguaArray(p, o.x, o.footY, (18 + 26 * ease.outCubic(u)) * sK, 8 * sK, t * 6, RED[2], G[4], fk, 6);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.18s 三柄实体带剑格血煞巨刃自上左右高速归体！
          if (t < 0.19) {
            var ku = ease.inQuad(clamp(t / 0.16)), af = t > 0.16 ? 1 - (t - 0.16) / 0.03 : 1;
            for (var i = 0; i < 3; i++) {
              var ang = -Math.PI / 2 + (i - 1) * 1.1;
              var dist = (46 - 38 * ku) * sK;
              var hx = o.x + Math.cos(ang) * dist, hy = o.y + Math.sin(ang) * dist;
              drawPixelSword(p, hx, hy, -Math.cos(ang), -Math.sin(ang), 24 * sK, 2.8 * sK, i === 1 ? [RED[1], RED[3], WHITE] : RED, af);
            }
          }
          if (t >= 0.16) {
            var age = t - 0.16, u = clamp(age / 0.4), fk = 1 - u;
            band(p, o.x, o.footY, (12 + 44 * ease.outCubic(u)) * sK, 0.22, 5.6 * fk, fk, RED, function (g) { return Math.sin(g) >= 0; }, u < 0.22);
            // 罡锋双月牙横环回旋爆发
            drawCrescentArc(p, o.x, o.y, (16 + 30 * ease.outCubic(u)) * sK, (10 + 18 * ease.outCubic(u)) * sK, t * 7, 0, 2.5, 6 * fk * sK, 1, u * 0.7, [RED[2], RED[4], WHITE], RED[3]);
            drawCrescentArc(p, o.x, o.y, (16 + 30 * ease.outCubic(u)) * sK, (10 + 18 * ease.outCubic(u)) * sK, t * 7 + Math.PI, 0, 2.5, 6 * fk * sK, 1, u * 0.7, [RED[2], RED[4], WHITE], RED[3]);
            if (u < 0.35) flare(p, o.x, o.y, 38 * sK * (1 - u / 0.35), 1 - u / 0.35, RED);
          }
          for (var si = 0; si < shards.list.length; si++) {
            var b = shards.list[si];
            drawCrystalShard(p, b.x, b.y, b.s, b.a, WHITE, G[4], G[2], Math.min(1, b.life / 0.16));
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 4. 斩玉（居合霜白弯月巨刃 + 24 块多边形碎玉晶块 + 寒雾冰裂）
  // =========================================================================
  FX.register({
    id: 'ability.zhanyu',
    category: 'physical',
    name: '斩玉',
    subtitle: '金行三阶 · 霜寒弯月居合碎玉',
    element: 'metal',
    elementLabel: '寒霜金剑',
    targetMode: 'single',
    glyph: '玉',
    accent: '#bae6fd',
    tags: ['双重霜白弯月弧', '24块碎玉棱晶', '寒霜冰裂'],
    desc: '剑光凝霜斩碎玉：极速居合双层霜白弯月剑弧斩穿主目标，崩碎漫天透明棱面玉晶与寒雾！',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#0a1c33', '#0369a1', '#38bdf8', '#bae6fd', '#e0f2fe', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.88 : 1.12;
      var cracks = [floorCrack(R, -1, 30 * sK), floorCrack(R, 1, 32 * sK)];
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var shards = new Bits({ ground: function () { return u.footY; } });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length + shards.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.075) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.036, shake: 0.2, amp: 4.8, targetIds: [u.id], skin: 'ice', damage: Math.round(340 + R.range(-18, 32)), crit: true, badge: '斩玉碎霜' });
            lights.add(u.x, u.y, 76 * sK, C[2], 0.95, 0.26);
            for (var s = 0; s < 24; s++) {
              var a = (dir > 0 ? 0 : Math.PI) + R.range(-1.35, 1.35), sp = R.range(110, 340) * sK;
              shards.add({ kind: B.CHUNK, x: u.x + R.range(-8, 8), y: u.y + R.range(-10, 10), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 55, g: 0.9, drag: 0.42, bounce: 0.3, life: R.range(0.24, 0.42), a: R.range(0, TAU), va: R.range(-18, 18), s: R.range(2.2, 4.4) * sK });
            }
            for (var i = 0; i < 68; i++) {
              var a2 = (dir > 0 ? 0 : Math.PI) + R.range(-1.4, 1.4), sp2 = R.range(120, 410) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, u.x, u.y + R.range(-8, 8), Math.cos(a2) * sp2, Math.sin(a2) * sp2 - 30, R.range(0.16, 0.36), R.pick([WHITE, C[4], C[3]]), R.range(1.0, 2.2));
            }
            for (var v = 0; v < 12; v++) {
              ps.spawn(P.VAPOUR, u.x + R.range(-16, 16) * sK, u.footY - R.range(2, 18), dir * R.range(35, 115), -R.range(12, 36), R.range(0.2, 0.36), C[4], R.range(3.5, 6.2) * sK);
            }
          }
          shards.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.075) {
            var age = t - 0.075, fk = 1 - clamp(age / 0.42);
            for (var ci = 0; ci < cracks.length; ci++) {
              for (var k = 1; k < cracks[ci].length; k++) p.line(u.x + cracks[ci][k - 1][0], u.footY + cracks[ci][k - 1][1], u.x + cracks[ci][k][0], u.footY + cracks[ci][k][1], age < 0.14 ? WHITE : C[3], fk);
            }
            band(p, u.x, u.footY, (10 + 38 * ease.outCubic(clamp(age / 0.32))) * sK, 0.22, 4.5 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, age < 0.07);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.045 && t < 0.38) {
            var age = t - 0.045, su = age / 0.335;
            var head = ease.outExpo(clamp(su / 0.18)), tail = smooth(0.22, 1.0, su);
            var a0 = dir > 0 ? -2.25 : -0.89, a1 = dir > 0 ? 1.1 : -4.24;
            drawCrescentArc(p, u.x - dir * 18 * sK, u.y, 44 * sK, 22 * sK, dir > 0 ? -0.15 : 0.15, a0, a1, 14 * sK, head, tail, C, C[2]);
            drawCrescentArc(p, u.x - dir * 12 * sK, u.y - 2, 50 * sK, 17 * sK, dir > 0 ? 0.12 : -0.12, a0 + 0.15, a1, 7 * sK, head, tail, [C[3], C[4], WHITE], C[3]);
            if (age < 0.18) flare(p, u.x, u.y, 38 * sK * (1 - age / 0.18), 1 - age / 0.18, C);
          }
          for (var si = 0; si < shards.list.length; si++) {
            var b = shards.list[si];
            drawCrystalShard(p, b.x, b.y, b.s, b.a, WHITE, C[3], C[1], Math.min(1, b.life / 0.16));
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 5. 踏云（斩玉·移形变招 · 幻身流云多弧剑网席卷全敌阵 + 次目标碎玉 X 斩）
  // =========================================================================
  FX.register({
    id: 'ability.zhanyu.tayun',
    category: 'physical',
    name: '踏云(移形斩玉)',
    subtitle: '移形变招 · 幻身流云多弧剑网扫全阵',
    element: 'metal',
    elementLabel: '移形流云',
    targetMode: 'allEnemies',
    glyph: '踏',
    accent: '#c084fc',
    tags: ['全阵三叠流云月牙', '青紫幻身残影', '次目标碎玉X斩'],
    desc: '移形状态下斩玉化作「踏云」：青紫流云幻身瞬步穿梭整片敌阵，斩出三道贯通全阵的紫霜弯月剑网！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#1e0a3d', '#6d28d9', '#c084fc', '#7dd3fc', '#e0f2fe', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, dir = env.dir, sK = env.isPortrait ? 0.86 : 1.1;
      var sweepRx = Math.min(env.w * 0.46, Math.max(48 * sK, tb.halfW + 34 * sK));
      var sweepRy = Math.min(env.h * 0.46, Math.max(40 * sK, tb.halfH + 22 * sK));
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var shards = new Bits({ ground: function () { return tb.footY; } });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + shards.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.11) {
            hit1 = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.032, shake: 0.22, amp: 5.2, targetIds: [primary.id], skin: 'void', damage: Math.round(380 + R.range(-20, 38)), crit: true, badge: '踏云·移形剑网' });
            lights.add(tb.cx, tb.cy, Math.max(sweepRx, sweepRy) * 1.15, C[2], 0.85, 0.28);
            for (var i = 0; i < 82; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(120, 380) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, h.x + R.range(-12, 12), h.y + R.range(-14, 14), Math.cos(a) * sp, Math.sin(a) * sp - 40, R.range(0.14, 0.34), R.pick([WHITE, C[4], C[3], C[2]]), R.range(0.9, 2.2));
            }
            for (var s = 0; s < 22; s++) {
              var hs = allT[s % allT.length], a2 = R.range(0, TAU), sp2 = R.range(100, 280) * sK;
              shards.add({ kind: B.CHUNK, x: hs.x, y: hs.y, vx: Math.cos(a2) * sp2, vy: Math.sin(a2) * sp2 - 50, g: 0.9, drag: 0.4, bounce: 0.3, life: R.range(0.24, 0.4), a: R.range(0, TAU), va: R.range(-18, 18), s: R.range(2, 3.8) * sK });
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'ice', damage: Math.round(260 + R.range(-15, 25)), badge: '踏云碎玉' });
          }
          shards.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          // 4 道高速掠过全敌阵的青紫剑客幻身残影
          if (t >= 0.04 && t < 0.44) {
            var fk = 1 - smooth(0.22, 0.44, t);
            for (var g = 0; g < 4; g++) {
              var gx = tb.cx + Math.cos(g * 1.6 + t * 10) * sweepRx * 0.72;
              var gy = tb.cy + Math.sin(g * 1.9 - t * 8) * sweepRy * 0.65;
              p.ellipse(gx, gy, 5.5 * sK, 14 * sK, g % 2 ? C[2] : C[3], 0.42 * fk);
              p.glow(gx, gy, 16 * sK, C[2], 0.25 * fk);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 三道不同倾角纵横全阵的紫霜流云巨月牙！
          var waves = [
            { t0: 0.06, rot: -0.28, a0: -2.0, a1: 1.5, w: 14 * sK, ramp: C },
            { t0: 0.14, rot: 0.32, a0: 1.45, a1: -2.05, w: 12 * sK, ramp: [C[1], C[3], C[4], WHITE] },
            { t0: 0.22, rot: 0.02, a0: -2.15, a1: 1.45, w: 10 * sK, ramp: [C[2], C[4], WHITE, WHITE] },
          ];
          for (var w = 0; w < waves.length; w++) {
            var wv = waves[w], age = t - wv.t0;
            if (age < 0 || age > 0.32) continue;
            var su = age / 0.32;
            drawCrescentArc(p, tb.cx - dir * 8, tb.cy, sweepRx * (0.94 + w * 0.06), sweepRy * (0.94 + w * 0.05), wv.rot * dir, dir > 0 ? wv.a0 : -wv.a0 - Math.PI, dir > 0 ? wv.a1 : -wv.a1 - Math.PI, wv.w, ease.outExpo(clamp(su / 0.2)), smooth(0.28, 1, su), wv.ramp, C[2]);
          }
          // 次要目标独立双弯月碎玉 X 斩
          if (t >= 0.22 && t < 0.56) {
            var su2 = (t - 0.22) / 0.34, xf = 1 - su2, xl = 20 * sK * ease.outExpo(clamp(su2 / 0.2));
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              p.beam(s.x - xl, s.y - xl * 0.72, s.x + xl, s.y + xl * 0.72, 3.6 * xf * sK, function (uu, vv) { return vv < 0.5 ? WHITE : C[3]; }, xf);
              p.beam(s.x + xl, s.y - xl * 0.72, s.x - xl, s.y + xl * 0.72, 3.2 * xf * sK, function (uu, vv) { return vv < 0.5 ? WHITE : C[2]; }, xf);
              if (su2 < 0.38) flare(p, s.x, s.y, 20 * sK * (1 - su2 / 0.38), 1 - su2 / 0.38, C);
            }
          }
          for (var bi = 0; bi < shards.list.length; bi++) drawCrystalShard(p, shards.list[bi].x, shards.list[bi].y, shards.list[bi].s, shards.list[bi].a, WHITE, C[3], C[1], Math.min(1, shards.list[bi].life / 0.16));
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 6. 瞬闪（雷电折跃剑轨 + 瞬身实体剑影背刺 + 破空音爆星环）
  // =========================================================================
  FX.register({
    id: 'ability.shunshan',
    category: 'physical',
    name: '瞬闪',
    subtitle: '金行三阶 · 折跃电轨背刺破空',
    element: 'metal',
    elementLabel: '极速雷剑',
    targetMode: 'single',
    glyph: '瞬',
    accent: '#fef08a',
    tags: ['雷光折跃残影', '实体巨剑背刺', '音爆星环爆裂'],
    desc: '身剑合一化电刺：起点爆出移形残影，沿锯齿雷电折跃轨迹瞬刺主目标身后，炸开白金音爆星环与百粒电花！',
    duration: 0.54,
    create: function (env) {
      var G = fit(['#261806', '#a16207', '#eab308', '#fde047', '#fef9c3', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.88 : 1.12;
      var ex = u.x + dir * 28 * sK, ey = u.y;
      var zBolt = zigzag(R, o.frontX, o.y, ex, ey, 0.16, 0.42);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[4], G[3], G[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.07) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.038, shake: 0.22, amp: 5.5, targetIds: [u.id], skin: 'gold', damage: Math.round(490 + R.range(-25, 45)), crit: true, badge: '瞬闪·雷刺' });
            lights.add(u.x, u.y, 82 * sK, G[3], 0.96, 0.28);
            for (var i = 0; i < 88; i++) {
              var a = (dir > 0 ? 0 : Math.PI) + R.range(-0.9, 0.9), sp = R.range(160, 480) * sK;
              ps.spawn(i % 4 === 0 ? P.STAR : P.SPARK, u.x, u.y + R.range(-8, 8), Math.cos(a) * sp, Math.sin(a) * sp - 25, R.range(0.14, 0.36), R.pick([WHITE, G[4], G[3]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.28) {
            var of = 1 - t / 0.28;
            p.ellipse(o.x, o.y, 7 * sK, 16 * sK, G[3], 0.5 * of);
            band(p, o.x, o.footY, (10 + 20 * (t / 0.28)) * sK, 0.24, 3 * of, of, G);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.025 && t < 0.42) {
            var age = t - 0.025, fk = 1 - age / 0.395, pr = ease.outExpo(clamp(age / 0.055));
            var hx = o.frontX + (ex - o.frontX) * pr, hy = o.y + (ey - o.y) * pr;
            var dx = ex - o.frontX, dy = ey - o.y, L = Math.hypot(dx, dy) || 1;
            strokeBolt(p, zBolt, 3.4 * fk * sK, G, fk);
            drawPixelSword(p, hx, hy, dx / L, dy / L, 34 * sK, 3.8 * sK, G, fk);
            // 3 道贯穿途中的破空音爆金环
            for (var r = 1; r <= 3; r++) {
              var q = r * 0.26;
              if (pr >= q) {
                var rx = o.frontX + dx * q, ry = o.y + dy * q;
                p.ellipse(rx, ry, 4.5 * sK * (1 + age * 3), 14 * sK * (1 + age * 2), r === 2 ? WHITE : G[3], fk * 0.85);
              }
            }
            if (age >= 0.04 && age < 0.22) {
              var ik = (age - 0.04) / 0.18;
              flare(p, u.x, u.y, 44 * sK * (1 - ik), 1 - ik, G);
              p.ring(u.x, u.y, (8 + 38 * ease.outCubic(ik)) * sK, 3.8 * (1 - ik), WHITE, 1 - ik);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 7. 破军（霸道双层赤金巨战刃弧横扫全敌阵 + 血焰冲浪 + 5 颗势不可挡战珠）
  // =========================================================================
  FX.register({
    id: 'ability.pojun',
    category: 'physical',
    name: '破军',
    subtitle: '金行群攻 · 赤金血焰战刃横扫全阵',
    element: 'metal',
    elementLabel: '破军血刃',
    targetMode: 'allEnemies',
    glyph: '军',
    accent: '#f59e0b',
    tags: ['双层赤金血战刃弧', '五颗势不可挡战珠', '次目标血月斩痕'],
    desc: '悍勇破军横扫千军：双层霸道赤金血焰巨刃横贯吞没整片敌阵，燃起血金火浪并蓄起五层势不可挡！',
    duration: 0.6,
    create: function (env) {
      var C = fit(['#2e0706', '#991b1b', '#dc2626', '#f97316', '#f59e0b', '#fde047', '#ffffff'], 7);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, dir = env.dir, sK = env.isPortrait ? 0.86 : 1.1;
      var sweepRx = Math.min(env.w * 0.46, Math.max(50 * sK, tb.halfW + 36 * sK));
      var sweepRy = Math.min(env.h * 0.46, Math.max(42 * sK, tb.halfH + 24 * sK));
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[5], C[3], C[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.11) {
            hit1 = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.038, shake: 0.26, amp: 6.0, targetIds: [primary.id], skin: 'gold', damage: Math.round(415 + R.range(-20, 42)), crit: true, badge: '破军·势不可挡×5' });
            lights.add(tb.cx, tb.cy, Math.max(sweepRx, sweepRy) * 1.2, C[3], 0.92, 0.3);
            for (var i = 0; i < 86; i++) {
              var h = allT[i % allT.length], a = (dir > 0 ? 0 : Math.PI) + R.range(-1.3, 1.3), sp = R.range(130, 420) * sK;
              ps.spawn(P.SPARK, h.x + R.range(-12, 12), h.y + R.range(-14, 14), Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.16, 0.38));
            }
            for (var f = 0; f < 18; f++) {
              var hf = allT[f % allT.length];
              ps.spawn(P.FIRE, hf.x + R.range(-14, 14), hf.footY - R.range(2, 22), dir * R.range(40, 140), -R.range(40, 120), R.range(0.16, 0.32), 0, R.range(3.2, 5.8) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.19) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(265 + R.range(-15, 25)), badge: '血刃横扫' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.11) {
            var u = clamp((t - 0.11) / 0.42), fk = 1 - u;
            for (var i = 0; i < allT.length; i++) band(p, allT[i].x, allT[i].footY, (10 + 28 * ease.outCubic(u)) * sK, 0.22, 4.4 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, u < 0.22);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 施法者背后五颗燃烧势不可挡战珠光环
          var bk = smooth(0, 0.08, t) * (1 - smooth(0.42, 0.59, t));
          for (var b = 0; b < 5; b++) {
            var ba = t * 13 + (b * TAU) / 5;
            var bx = o.x + Math.cos(ba) * 22 * sK, by = o.y + Math.sin(ba) * 11 * sK;
            p.circle(bx, by, 2.8 * sK, b % 2 ? WHITE : C[5], bk);
            p.glow(bx, by, 8 * sK, C[3], 0.4 * bk);
          }
          if (t >= 0.08 && t < 0.52) {
            var su = (t - 0.08) / 0.44, pr = ease.outExpo(clamp(su / 0.2)), tr = smooth(0.26, 1, su);
            var a0 = dir > 0 ? -1.95 : -1.19, a1 = dir > 0 ? 1.55 : -4.69;
            drawCrescentArc(p, tb.cx - dir * 10, tb.cy, sweepRx, sweepRy, dir > 0 ? -0.14 : 0.14, a0, a1, 20 * sK, pr, tr, C, C[3]);
            drawCrescentArc(p, tb.cx - dir * 4, tb.cy + 2, sweepRx * 0.84, sweepRy * 0.84, dir > 0 ? 0.16 : -0.16, a0 + 0.1, a1, 10 * sK, pr, tr, [C[3], C[5], WHITE], C[4]);
            if (su < 0.34) flare(p, primary.x, primary.y, 38 * sK * (1 - su / 0.34), 1 - su / 0.34, C);
          }
          // 次要目标独立双血月斩痕
          if (t >= 0.19 && t < 0.56) {
            var xu = (t - 0.19) / 0.37, xf = 1 - xu;
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              drawCrescentArc(p, s.x, s.y, 18 * sK, 14 * sK, 0.4 * si, -1.8, 1.4, 6 * sK, ease.outExpo(clamp(xu / 0.22)), smooth(0.3, 1, xu), [C[2], C[4], WHITE]);
              if (xu < 0.36) flare(p, s.x, s.y, 20 * sK * (1 - xu / 0.36), 1 - xu / 0.36, C);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 8. 罡气护体（立体六角蜂窝金罡晶盾 + 四向悬浮金符 + 双态常驻）
  // =========================================================================
  FX.register({
    id: 'ability.gangqi-huti',
    category: 'physical',
    buffLabel: '罡气盾',
    name: '罡气护体',
    subtitle: '体修护盾 · 立体六角金罡八卦盾',
    element: 'none',
    elementLabel: '金罡护盾',
    targetMode: 'self',
    glyph: '护',
    accent: '#fbbf24',
    tags: ['立体六角蜂窝晶盾', '四方金符聚阵', '双态护盾常驻'],
    desc: '精元凝罡气周身御万邪：四方悬浮金符归合，沿施法者周身凝成立体六角蜂窝赤金罡盾！',
    duration: 0.56,
    create: function (env) {
      var G = fit(FX.PAL.gold, 8), R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[6], G[5], G[4]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.12) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'shield', shield: 520, badge: '罡气护体' });
            for (var i = 0; i < 66; i++) {
              var a = R.range(0, TAU), rr = R.range(12, 28) * sK;
              ps.spawn(i % 2 ? P.STAR : P.SPARK, o.x + Math.cos(a) * rr, o.y + Math.sin(a) * rr, Math.cos(a) * 65, Math.sin(a) * 65 - 20, R.range(0.18, 0.38), R.pick([WHITE, G[6], G[5]]), R.range(0.9, 2.1));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t);
          drawBaguaArray(p, o.x, o.footY, 28 * sK, 8 * sK, t * 5, G[4], G[6], fk, 8);
          p.disc(o.x, o.y, 24 * sK * ease.outBack(clamp(t / 0.16)), G[2], 0.28 * fk);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t), sc = ease.outBack(clamp(t / 0.16));
          var r = 26 * sK * sc;
          // 双层逆向旋转立体六角棱格金盾 + 中心晶格连线
          drawBaguaArray(p, o.x, o.y, r, r, t * 2.8, G[4], WHITE, fk * 0.95, 6);
          drawBaguaArray(p, o.x, o.y, r * 0.68, r * 0.68, -t * 4.2, G[5], G[6], fk * 0.82, 6);
          p.ring(o.x, o.y, r * 1.12, 2.8 * fk, G[5], fk);
          for (var i = 0; i < 4; i++) {
            var a = t * 5 + (i * TAU) / 4;
            drawCrystalShard(p, o.x + Math.cos(a) * r * 1.15, o.y + Math.sin(a) * r * 0.85, 3.8 * sK, a, WHITE, G[5], G[3], fk);
          }
          if (t >= 0.12 && t < 0.28) flare(p, o.x, o.y, 32 * sK * (1 - (t - 0.12) / 0.16), 1 - (t - 0.12) / 0.16, G);
          p.glow(o.x, o.y, 40 * sK, G[4], 0.36 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var G = fit(FX.PAL.gold, 7);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) { drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.68, 5.5, t * 1.4, G[3], G[5], 0.68, 8); },
        draw: function (p, t, anc) {
          var r = Math.max(anc.w, anc.h) * 0.54;
          drawBaguaArray(p, anc.x, anc.y, r, r * 0.92, -t * 1.1, G[4], G[6], 0.62 + 0.14 * Math.sin(t * 4), 6);
        },
      };
    },
  });

  // =========================================================================
  // 9. 迸裂（燃血碎罡盾 + 全敌阵熔岩裂谷、36 块翻滚崩岩与爆炎火海）
  // =========================================================================
  FX.register({
    id: 'ability.benglie',
    category: 'physical',
    name: '迸裂',
    subtitle: '厚土群攻 · 燃血碎盾熔岩爆全阵',
    element: 'earth',
    elementLabel: '燃血厚土',
    targetMode: 'allEnemies',
    glyph: '裂',
    accent: '#ea580c',
    tags: ['护盾燃血爆碎', '全阵熔岩裂谷', '36块翻滚巨岩'],
    desc: '燃血碎罡盾，厚土裂山崩：施法者燃血爆碎金盾，猩红熔岩火浪与 36 块翻滚崩岩撕裂吞没整片敌阵！',
    duration: 0.6,
    create: function (env) {
      var C = fit(['#240605', '#7c140e', '#c2410c', '#f97316', '#fde047', '#ffffff'], 6);
      var S = fit(FX.PAL.earth, 8);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.1;
      var maxR = Math.max(50 * sK, Math.hypot(tb.halfW, tb.halfH) + 28 * sK);
      var cracks = allT.map(function (u) { return { u: u, list: [floorCrack(R, -1, 32 * sK), floorCrack(R, 1, 34 * sK)] }; });
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var bits = new Bits({ ground: function () { return tb.footY; } });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + bits.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.12) {
            hit1 = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.04, shake: 0.28, amp: 6.4, targetIds: [primary.id], skin: 'burn', damage: Math.round(455 + R.range(-25, 45)), crit: true, badge: '碎盾迸裂' });
            lights.add(tb.cx, tb.cy, maxR * 1.15, C[3], 0.92, 0.32);
            for (var i = 0; i < 36; i++) {
              var h = allT[i % allT.length], a = -Math.PI / 2 + R.range(-1.35, 1.35), sp = R.range(140, 390) * sK;
              bits.add({ kind: B.CHUNK, x: h.x + R.range(-16, 16), y: h.footY - 4, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 1.25, drag: 0.35, bounce: 0.35, life: R.range(0.28, 0.44), a: R.range(0, TAU), va: R.range(-18, 18), s: R.range(2.4, 5.0) * sK, pts: stoneShape(R) });
            }
            for (var j = 0; j < 84; j++) {
              var h2 = allT[j % allT.length], a2 = R.range(0, TAU), sp2 = R.range(120, 410) * sK;
              ps.spawn(j % 4 === 0 ? P.FIRE : P.SPARK, h2.x + R.range(-10, 10), h2.y + R.range(-10, 10), Math.cos(a2) * sp2, Math.sin(a2) * sp2 - 60, R.range(0.16, 0.38), 0, R.range(3.5, 6.2) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.2) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(285 + R.range(-15, 25)), badge: '熔岩震裂' });
          }
          bits.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.12) {
            var age = t - 0.12, u = clamp(age / 0.4), fk = 1 - u;
            band(p, tb.cx, tb.footY, (16 + tb.halfW * 2.0 * ease.outCubic(u)) * sK, 0.22, 6.4 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, u < 0.24);
            for (var ti = 0; ti < cracks.length; ti++) {
              var tc = cracks[ti];
              for (var ci = 0; ci < tc.list.length; ci++) {
                for (var k = 1; k < tc.list[ci].length; k++) p.line(tc.u.x + tc.list[ci][k - 1][0], tc.u.footY + tc.list[ci][k - 1][1], tc.u.x + tc.list[ci][k][0], tc.u.footY + tc.list[ci][k][1], age < 0.14 ? WHITE : C[3], fk);
              }
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.15) {
            var k = t / 0.15;
            drawBaguaArray(p, o.x, o.y, (20 + 14 * k) * sK, (20 + 14 * k) * sK, t * 12, C[3], WHITE, 1 - k, 6);
          }
          if (t >= 0.12) {
            var age = t - 0.12, u = clamp(age / 0.38), fk = 1 - u;
            p.ring(tb.cx, tb.cy, (10 + maxR * ease.outCubic(u)) * sK, Math.max(1.5, 5.8 * fk), u < 0.25 ? WHITE : C[3], fk);
            p.ring(tb.cx, tb.cy, (6 + maxR * 0.65 * ease.outCubic(u)) * sK, Math.max(1.2, 3.6 * fk), C[2], fk * 0.9);
            // 每个次要目标独立炸开血岩星爆环
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              if (age < 0.32) {
                var sk = age / 0.32;
                p.ring(s.x, s.y, (6 + 22 * ease.outCubic(sk)) * sK, 3 * (1 - sk), C[4], 1 - sk);
                if (sk < 0.38) flare(p, s.x, s.y, 20 * sK * (1 - sk / 0.38), 1 - sk / 0.38, C);
              }
            }
            if (age < 0.16) flare(p, primary.x, primary.y, 40 * sK * (1 - age / 0.16), 1 - age / 0.16, C);
          }
          for (var bi = 0; bi < bits.list.length; bi++) drawRock(p, bits.list[bi].x, bits.list[bi].y, bits.list[bi].s, bits.list[bi].a, bits.list[bi].pts, S, Math.min(1, bits.list[bi].life / 0.16));
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 10. 天罡断岳（百丈实体天罡巨阔刀旋劈全敌阵 + 百丈熔金断崖裂谷！）
  // =========================================================================
  FX.register({
    id: 'ability.tiangang-duanyue',
    category: 'physical',
    name: '天罡断岳',
    subtitle: '无极刀诀 · 百丈实体巨阔刀劈全阵',
    element: 'none',
    elementLabel: '天罡巨刀',
    targetMode: 'allEnemies',
    glyph: '断',
    accent: '#fef3c7',
    tags: ['实体天罡巨阔刀', '全阵断山大裂谷', '次目标断岳剑芒'],
    desc: '横刀蓄万钧一斩断山岳：天穹凝出一柄带厚背金环的百丈像素巨阔刀轰然旋劈全敌阵，撕开断崖熔金大裂谷！',
    duration: 0.6,
    create: function (env) {
      var G = fit(['#261408', '#854d0e', '#ca8a04', '#f59e0b', '#fef08a', '#ffffff'], 6);
      var S = fit(FX.PAL.earth, 8);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, dir = env.dir, sK = env.isPortrait ? 0.86 : 1.12;
      var sweepRx = Math.min(env.w * 0.46, Math.max(54 * sK, tb.halfW + 38 * sK));
      var sweepRy = Math.min(env.h * 0.46, Math.max(46 * sK, tb.halfH + 26 * sK));
      var cracks = allT.map(function (u) { return { u: u, list: [floorCrack(R, -1, 36 * sK), floorCrack(R, 1, 38 * sK)] }; });
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, G[4], G[3], G[2]] });
      var bits = new Bits({ ground: function () { return tb.footY; } });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;

      // 绘制带宽刃、金脊、刀柄的实体百丈天罡阔刀
      function drawGiantDao(p, pivotX, pivotY, ang, len, bladeW, alpha, heroWhite) {
        var c = Math.cos(ang), sn = Math.sin(ang), nx = -sn, ny = c;
        var steps = 22;
        for (var i = 0; i <= steps; i++) {
          var u = i / steps; // 0=刀柄 1=阔刀头
          var px = pivotX + c * (u * len), py = pivotY + sn * (u * len);
          var w = u < 0.16 ? bladeW * 0.25 : bladeW * (0.45 + 0.65 * Math.sin(Math.min(1, (u - 0.16) / 0.84) * Math.PI * 0.72));
          if (heroWhite) {
            p.line(px - nx * w * 0.4, py - ny * w * 0.4, px + nx * w, py + ny * w, WHITE, alpha);
          } else {
            p.line(px - nx * w * 0.35, py - ny * w * 0.35, px + nx * w * 0.25, py + ny * w * 0.25, G[2], alpha);
            p.line(px + nx * w * 0.25, py + ny * w * 0.25, px + nx * w * 0.75, py + ny * w * 0.75, G[4], alpha);
            p.line(px + nx * w * 0.75, py + ny * w * 0.75, px + nx * w, py + ny * w, WHITE, alpha);
          }
        }
        // 刀镡护手与刀尾环
        var gx = pivotX + c * (0.16 * len), gy = pivotY + sn * (0.16 * len);
        p.beam(gx - nx * bladeW * 0.9, gy - ny * bladeW * 0.9, gx + nx * bladeW * 1.1, gy + ny * bladeW * 1.1, 3.2 * sK, G[4], alpha);
        p.ring(pivotX, pivotY, 4 * sK, 1.5, G[4], alpha);
      }

      return {
        duration: 0.6,
        countParticles: function () { return ps.list.length + bits.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.15) {
            hit1 = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.044, shake: 0.3, amp: 6.8, targetIds: [primary.id], skin: 'gold', damage: Math.round(520 + R.range(-25, 50)), crit: true, badge: '天罡断岳' });
            lights.add(tb.cx, tb.cy, Math.max(sweepRx, sweepRy) * 1.25, G[3], 0.95, 0.34);
            for (var i = 0; i < 92; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(140, 440) * sK;
              ps.spawn(P.SPARK, h.x + R.range(-12, 12), h.y + R.range(-16, 12), Math.cos(a) * sp, Math.sin(a) * sp - 55, R.range(0.16, 0.4));
            }
            for (var b = 0; b < 24; b++) {
              var hb = allT[b % allT.length], a2 = -Math.PI / 2 + R.range(-1.3, 1.3), sp2 = R.range(130, 360) * sK;
              bits.add({ kind: B.CHUNK, x: hb.x + R.range(-14, 14), y: hb.footY - 4, vx: Math.cos(a2) * sp2, vy: Math.sin(a2) * sp2, g: 1.25, drag: 0.35, bounce: 0.34, life: R.range(0.28, 0.42), a: R.range(0, TAU), va: R.range(-16, 16), s: R.range(2.4, 4.8) * sK, pts: stoneShape(R) });
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'gold', damage: Math.round(310 + R.range(-18, 30)), badge: '断岳崩锋' });
          }
          bits.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.15) {
            var age = t - 0.15, u = clamp(age / 0.42), fk = 1 - u;
            band(p, tb.cx, tb.footY, (18 + tb.halfW * 2.1 * ease.outCubic(u)) * sK, 0.22, 6.5 * fk, fk, G, function (g) { return Math.sin(g) < 0; }, u < 0.24);
            for (var ti = 0; ti < cracks.length; ti++) {
              var tc = cracks[ti];
              for (var ci = 0; ci < tc.list.length; ci++) {
                for (var k = 1; k < tc.list[ci].length; k++) p.line(tc.u.x + tc.list[ci][k - 1][0], tc.u.footY + tc.list[ci][k - 1][1], tc.u.x + tc.list[ci][k][0], tc.u.footY + tc.list[ci][k][1], age < 0.16 ? WHITE : G[4], fk);
              }
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 实体百丈天罡巨阔刀凌空扬起 → 极速劈落横贯全敌阵！
          if (t < 0.48) {
            var swU = ease.inQuad(clamp((t - 0.04) / 0.12));
            var angStart = dir > 0 ? -2.35 : -0.79;
            var angEnd = dir > 0 ? 0.55 : Math.PI - 0.55;
            var ang = angStart + (angEnd - angStart) * swU;
            var pivotX = tb.cx - dir * Math.max(32 * sK, tb.halfW * 0.9), pivotY = tb.cy - 10 * sK;
            var daoLen = Math.min(env.h * 0.65, Math.max(72 * sK, tb.halfH * 1.35 + tb.halfW));
            var df = t < 0.16 ? smooth(0, 0.06, t) : 1 - smooth(0.22, 0.48, t);
            drawGiantDao(p, pivotX, pivotY, ang, daoLen, 13 * sK, df, t >= 0.15 && t < 0.19);
          }
          // 刀势劈出的超大弯月断山罡气弧！
          if (t >= 0.11 && t < 0.54) {
            var age = t - 0.11, su = age / 0.43;
            var a0 = dir > 0 ? -2.2 : -0.94, a1 = dir > 0 ? 1.15 : -4.29;
            drawCrescentArc(p, tb.cx - dir * 16, tb.cy, sweepRx, sweepRy, 0, a0, a1, 22 * sK, ease.outExpo(clamp(su / 0.18)), smooth(0.24, 1, su), G, G[3]);
            if (age < 0.18) flare(p, primary.x, primary.y, 44 * sK * (1 - age / 0.18), 1 - age / 0.18, G);
          }
          // 次要目标独立断山裂空弯月斩
          if (t >= 0.2 && t < 0.56) {
            var su2 = (t - 0.2) / 0.36;
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              drawCrescentArc(p, s.x, s.y, 18 * sK, 22 * sK, 0, -2.0, 1.3, 6.5 * sK, ease.outExpo(clamp(su2 / 0.2)), smooth(0.3, 1, su2), [G[2], G[4], WHITE]);
              if (su2 < 0.35) flare(p, s.x, s.y, 20 * sK * (1 - su2 / 0.35), 1 - su2 / 0.35, G);
            }
          }
          for (var bi = 0; bi < bits.list.length; bi++) drawRock(p, bits.list[bi].x, bits.list[bi].y, bits.list[bi].s, bits.list[bi].a, bits.list[bi].pts, S, Math.min(1, bits.list[bi].life / 0.16));
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 11. 惊鸿（对称十二片寒冰金羽实体剑翼绽开 + 霜金莲刃阵 + 双态常驻）
  // =========================================================================
  FX.register({
    id: 'ability.jinghong',
    category: 'physical',
    buffLabel: '惊鸿',
    name: '惊鸿',
    subtitle: '金行三阶 · 十二寒冰金羽剑翼绽放',
    element: 'metal',
    elementLabel: '惊鸿剑翼',
    targetMode: 'self',
    glyph: '鸿',
    accent: '#7dd3fc',
    tags: ['十二实体剑羽翼', '霜金剑气回旋弧', '双态剑翼常驻'],
    desc: '惊鸿照水掠寒芒，一息千锋未肯休：背后骤然绽开十二柄寒冰金羽实体剑翼，霜白剑气环绕疾旋！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#0c2a42', '#0284c7', '#38bdf8', '#bae6fd', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[4], C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'ice', badge: '惊鸿 · 十二剑翼' });
            for (var i = 0; i < 68; i++) {
              var a = R.range(0, TAU), sp = R.range(90, 290) * sK;
              ps.spawn(i % 2 ? P.STAR : P.SPARK, o.x, o.y, Math.cos(a) * sp, Math.sin(a) * sp - 25, R.range(0.18, 0.38), R.pick([WHITE, C[4], C[3]]), R.range(0.9, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.56, t), sp = ease.outBack(clamp(t / 0.16));
          drawBaguaArray(p, o.x, o.footY, 30 * sK * sp, 8 * sK * sp, t * 7, C[2], WHITE, fk, 8);
          // 背后对称 12 片实体惊鸿剑羽翼华丽绽开！
          for (var side = -1; side <= 1; side += 2) {
            for (var f = 0; f < 6; f++) {
              var ang = -0.18 - f * 0.22;
              var len = (36 - f * 3) * sK * sp;
              var ux = side * Math.cos(ang), uy = Math.sin(ang);
              drawPixelSword(p, o.x + ux * len, o.y - 4 + uy * len, ux, uy, len * 0.78, 2.2 * sK, f % 2 ? [C[1], C[3], WHITE] : [C[2], C[4], WHITE], fk);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var u = clamp(t / 0.52), fk = 1 - u;
          drawCrescentArc(p, o.x, o.y, 28 * sK, 14 * sK, t * 8, 0, 2.6, 6 * sK, 1, u * 0.8, C, C[2]);
          drawCrescentArc(p, o.x, o.y, 28 * sK, 14 * sK, t * 8 + Math.PI, 0, 2.6, 6 * sK, 1, u * 0.8, [C[2], C[4], WHITE], C[3]);
          if (u < 0.32) flare(p, o.x, o.y, 32 * sK * (1 - u / 0.32), 1 - u / 0.32, C);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#0284c7', '#7dd3fc', '#fde047', '#ffffff'], 4);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) {
          var fl = 0.94 + 0.06 * Math.sin(t * 5);
          for (var side = -1; side <= 1; side += 2) {
            for (var f = 0; f < 3; f++) {
              var ang = -0.25 - f * 0.32, len = (anc.w * 0.92 - f * 4) * fl;
              drawPixelSword(p, anc.x + side * Math.cos(ang) * len, anc.y - 2 + Math.sin(ang) * len, side * Math.cos(ang), Math.sin(ang), len * 0.72, 1.6, [C[0], C[1], WHITE], 0.82);
            }
          }
        },
        draw: function (p, t, anc) {
          for (var i = 0; i < 4; i++) {
            var a = t * 4.2 + (i * TAU) / 4;
            p.circle(anc.x + Math.cos(a) * anc.w * 0.62, anc.y + Math.sin(a) * anc.h * 0.42, 1.5, i % 2 ? WHITE : C[2], 0.9);
          }
        },
      };
    },
  });

  // =========================================================================
  // 12. 负岳（背后实心像素三峰古岳实体镇身 + 6 块刻面巨岩公转护体 + 双态常驻）
  // =========================================================================
  FX.register({
    id: 'ability.fuyue',
    category: 'physical',
    buffLabel: '负岳',
    name: '负岳',
    subtitle: '厚土三阶 · 实心古岳镇背+巨岩护体',
    element: 'earth',
    elementLabel: '厚土负岳',
    targetMode: 'self',
    glyph: '负',
    accent: '#d97706',
    tags: ['实心三峰古岳山体', '六块刻面巨岩公转', '双态反震常驻'],
    desc: '身负千岳镇狂澜，来锋几重还几重：身后巍然升起实心像素三峰金纹古岳，六块刻面巨岩绕身镇守！',
    duration: 0.58,
    create: function (env) {
      var S = fit(FX.PAL.earth, 8), G = fit(FX.PAL.magma, 5);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.12;
      var rockShapes = [];
      for (var r = 0; r < 6; r++) rockShapes.push(stoneShape(R));
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, G[4], G[3], S[6]] });
      var t = 0, sent = false;

      function drawBackPeak(p, cx, baseY, w, h, alpha) {
        if (alpha <= 0.02 || h < 4) return;
        var invW = 1 / Math.max(1, w), invH = 1 / Math.max(1, h);
        p.shade(cx - w, baseY - h, cx + w, baseY, function (px, py, out) {
          var u = (baseY - py) * invH;
          if (u < 0 || u > 1) return;
          var nx = (px - cx) * invW;
          var th = Math.max(1 - Math.pow(Math.abs(nx) / 0.62, 1.3), 0.68 - Math.pow(Math.abs(nx + 0.55) / 0.52, 1.3), 0.72 - Math.pow(Math.abs(nx - 0.56) / 0.52, 1.3));
          if (u > th) return;
          var edge = (th - u) * h < 1.8;
          out.c = edge ? G[4] : nx < 0 ? (u > 0.55 ? S[7] : S[5]) : (u > 0.55 ? S[4] : S[2]);
          out.a = alpha * 0.85;
        });
      }

      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + rockShapes.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.028, shake: 0.22, amp: 5.0, targetIds: [o.id], skin: 'gold', badge: '负岳 · 千岳反震' });
            for (var i = 0; i < 66; i++) {
              var a = -Math.PI / 2 + R.range(-1.35, 1.35), sp = R.range(90, 280) * sK;
              ps.spawn(i % 2 ? P.GRIT : P.SPARK, o.x + R.range(-22, 22) * sK, o.footY - 2, Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.2, 0.38), R.pick([S[6], S[5], G[3]]), 2);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t), sc = ease.outBack(clamp(t / 0.16));
          drawBackPeak(p, o.x, o.footY, 34 * sK, 52 * sK * sc, fk);
          drawBaguaArray(p, o.x, o.footY, 32 * sK * sc, 9 * sK * sc, t * 3.5, S[5], G[4], fk, 8);
          for (var i = 0; i < 6; i++) {
            var a = t * 5.2 + (i * TAU) / 6;
            if (Math.sin(a) < 0) drawRock(p, o.x + Math.cos(a) * 28 * sK, o.y + Math.sin(a) * 12 * sK, 3.8 * sK, t * 4 + i, rockShapes[i], S, fk);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.36, 0.58, t);
          for (var i = 0; i < 6; i++) {
            var a = t * 5.2 + (i * TAU) / 6;
            if (Math.sin(a) >= 0) drawRock(p, o.x + Math.cos(a) * 28 * sK, o.y + Math.sin(a) * 12 * sK, 4.4 * sK, t * 4 + i, rockShapes[i], S, fk);
          }
          p.glow(o.x, o.y, 40 * sK, G[2], 0.38 * fk);
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var S = fit(FX.PAL.earth, 8), G = fit(FX.PAL.magma, 5), R = new Rng(env.seed);
      var shapes = [stoneShape(R), stoneShape(R), stoneShape(R), stoneShape(R)];
      return {
        countParticles: function () { return 4; },
        drawBack: function (p, t, anc) {
          drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.72, 5.5, t * 1.1, S[5], G[3], 0.68, 6);
          for (var i = 0; i < 4; i++) {
            var a = t * 2.2 + (i * TAU) / 4;
            if (Math.sin(a) < 0) drawRock(p, anc.x + Math.cos(a) * anc.w * 0.64, anc.y + Math.sin(a) * 10, 3.2, t * 2 + i, shapes[i], S, 0.85);
          }
        },
        draw: function (p, t, anc) {
          for (var i = 0; i < 4; i++) {
            var a = t * 2.2 + (i * TAU) / 4;
            if (Math.sin(a) >= 0) drawRock(p, anc.x + Math.cos(a) * anc.w * 0.64, anc.y + Math.sin(a) * 10, 3.6, t * 2 + i, shapes[i], S, 0.92);
          }
        },
      };
    },
  });
})(window);
