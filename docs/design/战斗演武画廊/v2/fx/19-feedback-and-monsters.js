/**
 * 19 · 普攻五式 · 妖兽三技 · 特质与追忆装备触发 · 通用暴击与生死反馈（S 级像素体渲染重铸版 · 14 项 · 全员 <= 0.58s）
 * 彻底淘汰直线普攻与简陋柱子：弯月刀弧着色器、血盆弧口实体獠牙、宽扇形龙息炎洪、三道弯爪弧痕、八芒真伤裂星、恶雷与星陨天降！
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Bits = FX.Bits, Lights = FX.Lights, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, scorchFloor = FX.scorchFloor, floorCrack = FX.floorCrack, unlight = FX.unlight;
  var drawFlame = FX.drawFlame, drawPixelLotus = FX.drawPixelLotus, drawPixelSword = FX.drawPixelSword, drawTaijiDisc = FX.drawTaijiDisc;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  // =========================================================================
  // 共享 S 级高对比弯月剑弧着色器（深墨衬底 + 饱和刀身 + 纯白锋利外刃 + 辉光）
  // =========================================================================
  function drawSlashArc(p, cx, cy, r, thickness, aStart, aEnd, prog, pal, alpha) {
    if (alpha <= 0.02 || prog <= 0.02) return;
    var curEnd = aStart + (aEnd - aStart) * clamp(prog);
    var curStart = aStart + (aEnd - aStart) * clamp((prog - 0.56) * 1.45);
    var span = curEnd - curStart;
    if (Math.abs(span) < 0.05) return;
    var segs = 14, outer = [], inner = [], rimOuter = [], rimInner = [];
    for (var i = 0; i <= segs; i++) {
      var u = i / segs, a = curStart + span * u;
      var taper = Math.sin(u * Math.PI);
      var w = thickness * (0.24 + 0.76 * taper);
      var ca = Math.cos(a), sa = Math.sin(a);
      rimOuter.push([cx + ca * (r + w * 0.68 + 1.8), cy + sa * (r + w * 0.68 + 1.8)]);
      rimInner.unshift([cx + ca * (r - w * 0.88 - 1.8), cy + sa * (r - w * 0.88 - 1.8)]);
      outer.push([cx + ca * (r + w * 0.58), cy + sa * (r + w * 0.58)]);
      inner.unshift([cx + ca * (r - w * 0.76), cy + sa * (r - w * 0.76)]);
    }
    // 深墨衬底描边：确保在浅色宣纸与暗黑战场下均极度锐利醒目
    p.poly(rimOuter.concat(rimInner), pal[0], alpha * 0.76);
    p.poly(outer.concat(inner), pal[2], alpha * 0.96);
    // 锋利纯白双层外刃高光弧线
    for (var k = 1; k < outer.length; k++) {
      p.line(outer[k - 1][0], outer[k - 1][1], outer[k][0], outer[k][1], WHITE, alpha);
    }
    var midA = (curStart + curEnd) * 0.5;
    p.glow(cx + Math.cos(midA) * r, cy + Math.sin(midA) * r, Math.max(18, r * 0.85), pal[2], alpha * 0.48);
  }

  /** 像素实体「弯月爪痕」（两头尖锐中间粗弧，用于巨猿震击） */
  function drawCurvedClaw(p, cx, cy, len, bend, ang, thickness, prog, pal, alpha) {
    if (alpha <= 0.02 || prog <= 0.02) return;
    var ca = Math.cos(ang), sa = Math.sin(ang), nx = -sa, ny = ca;
    var segs = 10, top = [], bot = [];
    for (var i = 0; i <= segs; i++) {
      var u = (i / segs) * clamp(prog);
      var s = (u - 0.5) * len;
      var curve = Math.sin(u * Math.PI) * bend;
      var mx = cx + ca * s + nx * curve, my = cy + sa * s + ny * curve;
      var w = thickness * Math.sin((i / segs) * Math.PI);
      top.push([mx + nx * w * 0.5, my + ny * w * 0.5]);
      bot.unshift([mx - nx * w * 0.5, my - ny * w * 0.5]);
    }
    p.poly(top.concat(bot), pal[2], alpha * 0.94);
    for (var k = 1; k < top.length; k++) p.line(top[k - 1][0], top[k - 1][1], top[k][0], top[k][1], WHITE, alpha * 0.9);
  }

  /** 绘制攻方→目标的凌厉起手掠光轨迹（未命中时偏斜擦身掠过） */
  function drawStrikeApproach(p, o, u, dir, progress, pal, alpha, sK, missed) {
    if (alpha <= 0.02 || progress <= 0.01) return;
    var tx = missed ? u.x + dir * 18 * sK : u.x;
    var ty = missed ? u.y - 24 * sK : u.y;
    var sx = o.frontX !== undefined ? o.frontX : o.x;
    var sy = o.y;
    var head = clamp(progress);
    var tail = clamp((progress - 0.36) * 1.56);
    if (head - tail < 0.02) return;
    var x0 = sx + (tx - sx) * tail, y0 = sy + (ty - sy) * tail;
    var x1 = sx + (tx - sx) * head, y1 = sy + (ty - sy) * head;
    p.beam(x0, y0, x1, y1, (missed ? 3.2 : 5.2) * sK * alpha, function (uu, vv) {
      return vv < 0.35 ? WHITE : (vv < 0.72 ? pal[2] : pal[0]);
    }, alpha * (missed ? 0.68 : 0.9));
    // 攻方起手闪光
    if (progress < 0.55) {
      var gk = 1 - progress / 0.55;
      sparkle(p, sx, sy, 5 * sK * gk, pal[2], WHITE, gk * 0.65);
    }
  }

  // =========================================================================
  // 五态随机打击结算系统（普通命中 / 未命中 / 破招 / 被化解 / 暴击，各 3 种随机变体）
  // =========================================================================
  function createOutcomeFeedback(kind, env, explicitVariant, delayStart) {
    var R = new Rng(((env.seed | 0) * 1664525 + 1013904223) >>> 0);
    var u = env.primaryTarget || env.origin;
    var o = env.origin || u;
    var dir = env.dir || 1;
    var sK = env.isPortrait ? 0.92 : 1.12;
    var unitR = Math.max(24, Math.min(48, Math.max(u.w || 32, u.h || 42) * 0.58)) * sK;
    var variant = typeof explicitVariant === 'number'
      ? Math.abs(explicitVariant | 0) % 3
      : Math.floor(R.next() * 3);
    var delay = delayStart || 0;
    var dur = kind === 'crit' ? 0.52 : (kind === 'break' ? 0.5 : (kind === 'parry' ? 0.48 : (kind === 'miss' ? 0.44 : 0.42)));

    var pal;
    if (kind === 'crit') pal = fit(['#3b0712', '#ea580c', '#f59e0b', '#fef08a', '#ffffff'], 5);
    else if (kind === 'break') pal = fit(['#2a0407', '#b91c1c', '#ef4444', '#fb923c', '#fef08a', '#ffffff'], 6);
    else if (kind === 'parry') pal = fit(['#042f2e', '#0d9488', '#2dd4bf', '#fde047', '#ffffff'], 5);
    else if (kind === 'miss') pal = fit(['#0f172a', '#38bdf8', '#94a3b8', '#e2e8f0', '#ffffff'], 5);
    else pal = fit(['#271206', '#d97706', '#fbbf24', '#fef08a', '#ffffff'], 5);

    var ps = new Particles({
      rng: R,
      ground: function () { return u.footY; },
      sparks: [WHITE, pal[pal.length - 2], pal[Math.max(1, pal.length - 3)]],
    });
    var shards = [];
    var bolts = [];
    var cracks = [];
    var t = 0, triggered = false;

    function triggerBurst() {
      triggered = true;
      if (kind === 'hit') {
        var nHit = variant === 2 ? 32 : 26;
        for (var i = 0; i < nHit; i++) {
          var ha = variant === 0
            ? R.range(0, TAU)
            : (dir > 0 ? 0 : Math.PI) + R.range(-1.15, 1.15);
          var hsp = R.range(95, 290) * sK;
          ps.spawn(i % 4 === 0 ? P.STAR : P.SPARK, u.x + R.range(-6, 6), u.y + R.range(-6, 6), Math.cos(ha) * hsp, Math.sin(ha) * hsp - 28, R.range(0.14, 0.3), R.pick([WHITE, pal[3], pal[2]]), R.range(1.0, 2.0));
        }
      } else if (kind === 'miss') {
        for (var mi = 0; mi < 24; mi++) {
          var ma = R.range(0, TAU), msp = R.range(35, 125) * sK;
          ps.spawn(mi % 2 === 0 ? P.MOTE : P.SMOKE, u.x + R.range(-18, 18) * sK, u.y + R.range(-16, 16) * sK, Math.cos(ma) * msp + dir * 24, -Math.abs(Math.sin(ma) * msp) - 22, R.range(0.18, 0.36), mi % 3 === 0 ? WHITE : pal[1], R.range(1.1, 2.8) * sK);
        }
      } else if (kind === 'break') {
        if (variant === 1) {
          cracks = [floorCrack(R, -1, unitR * 0.95), floorCrack(R, 1, unitR * 0.95)];
        }
        // 碎甲飞片（供变体 0/2 使用）
        var scnt = variant === 0 ? 12 : 8;
        for (var si = 0; si < scnt; si++) {
          var sa = (si / scnt) * TAU + R.range(-0.25, 0.25);
          var ssp = R.range(85, 225) * sK;
          shards.push({
            x: u.x + Math.cos(sa) * 6 * sK,
            y: u.y + Math.sin(sa) * 6 * sK,
            vx: Math.cos(sa) * ssp,
            vy: Math.sin(sa) * ssp - 45,
            rot: R.range(0, TAU),
            vr: R.range(-14, 14),
            sz: R.range(3.8, 7.2) * sK,
            col: si % 3 === 0 ? pal[4] : (si % 2 === 0 ? pal[2] : pal[3]),
          });
        }
        for (var bi = 0; bi < 44; bi++) {
          var ba = R.range(0, TAU), bsp = R.range(110, 360) * sK;
          ps.spawn(bi % 3 === 0 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(ba) * bsp, Math.sin(ba) * bsp - 35, R.range(0.14, 0.34), R.pick([WHITE, pal[4], pal[2], pal[3]]), R.range(1.1, 2.2));
        }
      } else if (kind === 'parry') {
        // 弹反火花朝攻方反方向迸射（清脆弹刀感！）
        var backAng = dir > 0 ? Math.PI : 0;
        for (var pi = 0; pi < 36; pi++) {
          var pa = pi < 22 ? backAng + R.range(-1.15, 1.15) : R.range(0, TAU);
          var psp = R.range(105, 310) * sK;
          ps.spawn(pi % 3 === 0 ? P.STAR : P.SPARK, u.x - dir * 8 * sK, u.y, Math.cos(pa) * psp, Math.sin(pa) * psp - 30, R.range(0.14, 0.32), pi % 2 === 0 ? pal[3] : (pi % 3 === 0 ? WHITE : pal[2]), R.range(1.0, 2.1));
        }
      } else if (kind === 'crit') {
        if (variant === 1) {
          for (var ci = 0; ci < 4; ci++) {
            var ca = (ci * TAU) / 4 + 0.78;
            bolts.push(zigzag(R, u.x, u.y, u.x + Math.cos(ca) * unitR * 1.45, u.y + Math.sin(ca) * unitR * 1.45, 0.28, 0.25, 1));
          }
        }
        for (var ki = 0; ki < 64; ki++) {
          var ka = R.range(0, TAU), ksp = R.range(125, 440) * sK;
          ps.spawn(ki % 3 === 0 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(ka) * ksp, Math.sin(ka) * ksp - 45, R.range(0.16, 0.38), R.pick([WHITE, pal[3], pal[2], pal[1]]), R.range(1.2, 2.5));
        }
      }
    }

    return {
      duration: delay + dur,
      variant: variant,
      kind: kind,
      countParticles: function () { return ps.list.length + shards.length; },
      update: function (dt) {
        t += dt;
        if (!triggered && t >= delay) triggerBurst();
        if (triggered) {
          for (var i = 0; i < shards.length; i++) {
            var sh = shards[i];
            sh.x += sh.vx * dt;
            sh.y += sh.vy * dt;
            sh.vy += 420 * dt;
            sh.rot += sh.vr * dt;
          }
          ps.update(dt);
        }
      },
      drawBack: function (p) {
        if (!triggered) return;
        var age = t - delay, q = clamp(age / dur), fk = 1 - q;
        if (kind === 'break' && variant === 1) {
          scorchFloor(p, u.x, u.footY, unitR * 0.85, fk * 0.9, fk * 0.9, 4);
          for (var cr = 0; cr < cracks.length; cr++) {
            var pts = cracks[cr];
            for (var cj = 1; cj < pts.length; cj++) {
              p.line(u.x + pts[cj - 1][0], u.footY + pts[cj - 1][1], u.x + pts[cj][0], u.footY + pts[cj][1], cj % 2 === 0 ? pal[4] : pal[2], fk);
            }
          }
        } else if (kind === 'crit' && variant === 2) {
          scorchFloor(p, u.x, u.footY, unitR * 0.95, fk, fk, 5);
        } else if (kind === 'miss' && variant === 2) {
          band(p, u.x, u.footY - 2, (12 + unitR * 0.85 * ease.outCubic(q)) * sK, 0.34, 3.2 * fk, fk * 0.85, [pal[0], pal[1], pal[3], WHITE]);
        }
        ps.draw(p, 'back');
      },
      draw: function (p) {
        if (!triggered) return;
        var age = t - delay, q = clamp(age / dur), fk = 1 - smooth(0.28, 1.0, q);
        if (fk <= 0.02) { ps.draw(p, 'front'); return; }

        if (kind === 'hit') {
          if (variant === 0) {
            // 变体 0 · 裂斩星花
            var r0 = unitR * (0.28 + 0.68 * ease.outCubic(q));
            p.ring(u.x, u.y, r0 + 1.5, 4.2 * fk, pal[0], fk * 0.65);
            p.ring(u.x, u.y, r0, 2.8 * fk, q < 0.3 ? WHITE : pal[2], fk * 0.95);
            for (var h0 = 0; h0 < 4; h0++) {
              var ha0 = (h0 * TAU) / 4 + 0.4;
              var hl0 = unitR * (0.65 + 0.25 * ease.outExpo(clamp(age / 0.1))) * fk;
              p.beam(u.x - Math.cos(ha0) * hl0 * 0.2, u.y - Math.sin(ha0) * hl0 * 0.2, u.x + Math.cos(ha0) * hl0, u.y + Math.sin(ha0) * hl0, 3.6 * fk * sK, function (uu, vv) { return vv < 0.45 ? WHITE : pal[2]; }, fk);
            }
            if (age < 0.16) flare(p, u.x, u.y, unitR * 0.78 * (1 - age / 0.16), 1 - age / 0.16, pal);
          } else if (variant === 1) {
            // 变体 1 · 震波气爆
            var r1 = unitR * (0.22 + 0.92 * ease.outCubic(q));
            p.ring(u.x + dir * 4 * sK, u.y, r1, 4.4 * fk, pal[2], fk * 0.92);
            p.ring(u.x - dir * 3 * sK, u.y, r1 * 0.64, 2.8 * fk, WHITE, fk * 0.88);
            p.circle(u.x, u.y, Math.max(2, unitR * 0.34 * (1 - q)), q < 0.35 ? WHITE : pal[3], fk * 0.9);
          } else {
            // 变体 2 · 双痕追火花
            var len2 = unitR * 0.95 * ease.outExpo(clamp(age / 0.09));
            var angA = -0.68, angB = 0.78;
            p.beam(u.x - Math.cos(angA) * len2, u.y - Math.sin(angA) * len2, u.x + Math.cos(angA) * len2, u.y + Math.sin(angA) * len2, 5.2 * fk * sK, function (uu, vv) { return vv < 0.35 ? WHITE : (vv < 0.75 ? pal[2] : pal[0]); }, fk);
            p.beam(u.x - Math.cos(angB) * len2 * 0.78, u.y - Math.sin(angB) * len2 * 0.78, u.x + Math.cos(angB) * len2 * 0.78, u.y + Math.sin(angB) * len2 * 0.78, 3.8 * fk * sK, function (uu, vv) { return vv < 0.4 ? WHITE : pal[1]; }, fk * 0.9);
            p.ring(u.x, u.y, unitR * (0.2 + 0.58 * ease.outCubic(q)), 2.5 * fk, pal[3], fk * 0.85);
          }
          p.glow(u.x, u.y, unitR * 1.15, pal[2], 0.48 * fk);
        } else if (kind === 'miss') {
          if (variant === 0) {
            // 变体 0 · 身法残影（2 道错位像素虚影 + 3 道斜掠风纹）
            for (var g = 1; g <= 2; g++) {
              var gx = u.x + dir * (g * 14 * ease.outCubic(q)) * sK;
              var ga = fk * (g === 1 ? 0.78 : 0.48);
              var gw = unitR * 0.38, gh = unitR * 0.62;
              p.ring(gx, u.y - gh * 0.46, gw * 0.58, 2.2, pal[1], ga);
              p.poly([[gx - gw * 0.85, u.y + gh * 0.55], [gx - gw * 0.5, u.y - gh * 0.15], [gx + gw * 0.5, u.y - gh * 0.15], [gx + gw * 0.85, u.y + gh * 0.55]], pal[1], ga * 0.42);
              p.line(gx - gw * 0.85, u.y + gh * 0.55, gx - gw * 0.5, u.y - gh * 0.15, WHITE, ga * 0.85);
              p.line(gx + gw * 0.85, u.y + gh * 0.55, gx + gw * 0.5, u.y - gh * 0.15, WHITE, ga * 0.85);
            }
            for (var wi = -1; wi <= 1; wi++) {
              var wy = u.y + wi * 11 * sK;
              var wx0 = u.x - dir * 18 * sK, wx1 = u.x + dir * (14 + 22 * ease.outCubic(q)) * sK;
              p.beam(wx0, wy, wx1, wy - 4 * sK, 2.4 * fk * sK, wi === 0 ? WHITE : pal[1], fk * 0.85);
            }
          } else if (variant === 1) {
            // 变体 1 · 掠空斩偏（目标侧上方空斩裂风 + 双螺旋风环）
            var ox = u.x + dir * 12 * sK, oy = u.y - unitR * 0.55;
            drawSlashArc(p, ox, oy, unitR * 0.82, 6.2 * sK, dir > 0 ? -1.4 : -1.7, dir > 0 ? 0.5 : -3.6, ease.outCubic(clamp(age / 0.15)), pal, fk * 0.9);
            p.ring(ox, oy, unitR * (0.2 + 0.68 * ease.outCubic(q)), 2.4 * fk, pal[1], fk * 0.82);
            p.ring(u.x, u.y, unitR * (0.32 + 0.45 * ease.outCubic(q)), 1.8 * fk, WHITE, fk * 0.65);
          } else {
            // 变体 2 · 轻烟遁步（左右急闪双风弧 + 银青虚影环）
            drawSlashArc(p, u.x, u.y, unitR * 0.72, 5.0 * sK, -2.2 + q * 1.4, -0.5 + q * 1.4, 0.85, pal, fk * 0.88);
            drawSlashArc(p, u.x, u.y, unitR * 0.72, 5.0 * sK, 0.9 + q * 1.4, 2.6 + q * 1.4, 0.85, pal, fk * 0.88);
            sparkle(p, u.x + dir * 14 * sK, u.y - 8 * sK, 7 * sK * fk, pal[1], WHITE, fk * 0.8);
          }
          p.glow(u.x, u.y, unitR * 1.05, pal[1], 0.36 * fk);
        } else if (kind === 'break') {
          if (variant === 0) {
            // 变体 0 · 碎甲崩盾（被拦腰劈开的裂盾 + 12 块旋转碎甲多边形）
            var split = 4 + 18 * ease.outCubic(q);
            var sr = unitR * 0.68;
            // 左半裂盾
            p.poly([
              [u.x - split * 0.5 - sr * 0.72, u.y - sr * 0.65],
              [u.x - split * 0.35, u.y - sr * 0.78],
              [u.x - split * 0.55, u.y + sr * 0.12],
              [u.x - split * 0.3, u.y + sr * 0.78],
              [u.x - split * 0.5 - sr * 0.72, u.y + sr * 0.32],
            ], pal[2], fk * 0.72);
            // 右半裂盾
            p.poly([
              [u.x + split * 0.35, u.y - sr * 0.78],
              [u.x + split * 0.5 + sr * 0.72, u.y - sr * 0.65],
              [u.x + split * 0.5 + sr * 0.72, u.y + sr * 0.32],
              [u.x + split * 0.3, u.y + sr * 0.78],
              [u.x + split * 0.55, u.y + sr * 0.12],
            ], pal[3], fk * 0.72);
            // 中心斜劈裂光
            p.beam(u.x - sr * 0.45, u.y - sr * 0.95, u.x + sr * 0.45, u.y + sr * 0.95, 6.2 * fk * sK, function (uu, vv) { return vv < 0.4 ? WHITE : pal[2]; }, fk);
            p.ring(u.x, u.y, unitR * (0.28 + 1.08 * ease.outCubic(q)), 4.6 * fk, pal[2], fk * 0.95);
          } else if (variant === 1) {
            // 变体 1 · 裂星贯破（6 道粗砺猩红熔金裂空星芒 + 双层冲击波）
            for (var bk = 0; bk < 6; bk++) {
              var bang = (bk * TAU) / 6 + 0.25;
              var blen = unitR * (0.55 + 0.85 * ease.outExpo(clamp(age / 0.12)));
              p.beam(u.x, u.y, u.x + Math.cos(bang) * blen, u.y + Math.sin(bang) * blen, (bk % 2 === 0 ? 5.6 : 3.8) * fk * sK, function (uu, vv) { return vv < 0.35 ? WHITE : (vv < 0.72 ? pal[2] : pal[0]); }, fk);
            }
            p.ring(u.x, u.y, unitR * (0.3 + 1.15 * ease.outCubic(q)), 5.0 * fk, pal[2], fk * 0.95);
            p.ring(u.x, u.y, unitR * (0.18 + 0.72 * ease.outCubic(q)), 3.0 * fk, pal[4], fk * 0.9);
            if (age < 0.18) flare(p, u.x, u.y, unitR * 1.05 * (1 - age / 0.18), 1 - age / 0.18, pal);
          } else {
            // 变体 2 · 断刃重震（巨幅赤红斜切重斩 + 上下反向震波半月环）
            drawSlashArc(p, u.x, u.y, unitR * 1.05, 11.5 * sK, -1.65, 1.15, ease.outCubic(clamp(age / 0.15)), pal, fk);
            p.ring(u.x, u.y - 8 * sK, unitR * (0.24 + 0.95 * ease.outCubic(q)), 4.2 * fk, pal[3], fk * 0.9);
            p.ring(u.x, u.y + 8 * sK, unitR * (0.24 + 0.95 * ease.outCubic(q)), 4.2 * fk, pal[2], fk * 0.9);
          }
          // 绘制旋转飞散的破甲碎块
          for (var sj = 0; sj < shards.length; sj++) {
            var sd = shards[sj], cs = Math.cos(sd.rot), sn = Math.sin(sd.rot), sz = sd.sz * fk;
            if (sz < 1) continue;
            p.poly([
              [sd.x + cs * sz, sd.y + sn * sz],
              [sd.x - sn * sz * 0.7, sd.y + cs * sz * 0.7],
              [sd.x - cs * sz * 0.9, sd.y - sn * sz * 0.9],
            ], sd.col, fk);
            p.dot(sd.x, sd.y, WHITE, fk * 0.9);
          }
          p.glow(u.x, u.y, unitR * 1.45, pal[2], 0.62 * fk);
        } else if (kind === 'parry') {
          var shieldX = u.x - dir * 8 * sK;
          if (variant === 0) {
            // 变体 0 · 青玉六角八卦御盾 + 弹刀金闪
            var pr0 = unitR * (0.58 + 0.38 * ease.outCubic(q));
            var hexPts = [];
            for (var hi = 0; hi < 6; hi++) {
              var ha = (hi * TAU) / 6 + age * 1.4;
              hexPts.push([shieldX + Math.cos(ha) * pr0, u.y + Math.sin(ha) * pr0]);
            }
            p.poly(hexPts, pal[1], fk * 0.34);
            for (var hj = 0; hj < 6; hj++) {
              p.beam(hexPts[hj][0], hexPts[hj][1], hexPts[(hj + 1) % 6][0], hexPts[(hj + 1) % 6][1], 3.4 * fk * sK, hj % 2 === 0 ? WHITE : pal[2], fk);
            }
            p.ring(shieldX, u.y, pr0 * 0.75, 2.8 * fk, pal[3], fk * 0.9);
            if (age < 0.16) flare(p, shieldX, u.y, unitR * 0.72 * (1 - age / 0.16), 1 - age / 0.16, [pal[0], pal[2], pal[3], WHITE]);
          } else if (variant === 1) {
            // 变体 1 · 太极卸力旋涡（旋转像素太极双鱼 + 双切线青白卸力弧带）
            var tr1 = unitR * (0.55 + 0.32 * ease.outCubic(q));
            drawTaijiDisc(p, shieldX, u.y, tr1, age * 8.5, WHITE, pal[0], pal[2], fk * 0.92);
            drawSlashArc(p, shieldX, u.y, tr1 * 1.18, 5.2 * sK, age * 6, age * 6 + 2.2, 0.85, pal, fk * 0.88);
            drawSlashArc(p, shieldX, u.y, tr1 * 1.18, 5.2 * sK, age * 6 + Math.PI, age * 6 + Math.PI + 2.2, 0.85, pal, fk * 0.88);
          } else {
            // 变体 2 · 兵刃交锋弹反（青金竖架格挡刀光 + 金属交鸣十字白金爆闪 + 反震半环）
            var br2 = unitR * 0.92;
            p.beam(shieldX - dir * 8 * sK, u.y - br2, shieldX + dir * 10 * sK, u.y + br2, 6.2 * fk * sK, function (uu, vv) { return vv < 0.42 ? WHITE : (vv < 0.78 ? pal[2] : pal[0]); }, fk);
            p.beam(shieldX - dir * br2 * 0.7, u.y + 8 * sK, shieldX + dir * br2 * 0.7, u.y - 8 * sK, 4.4 * fk * sK, function (uu, vv) { return vv < 0.45 ? WHITE : pal[3]; }, fk);
            p.ring(shieldX, u.y, unitR * (0.24 + 0.85 * ease.outCubic(q)), 3.6 * fk, pal[3], fk * 0.9);
            if (age < 0.18) sparkle(p, shieldX, u.y, 13 * sK * (1 - age / 0.18), pal[3], WHITE, 1 - age / 0.18);
          }
          p.glow(shieldX, u.y, unitR * 1.25, pal[2], 0.54 * fk);
        } else if (kind === 'crit') {
          if (variant === 0) {
            // 变体 0 · 八芒白金刃星（S 级暴击招牌）
            for (var b0 = 0; b0 < 8; b0++) {
              var ca0 = (b0 * TAU) / 8 + 0.18;
              var cl0 = unitR * (b0 % 2 === 0 ? 1.48 : 0.86) * ease.outExpo(clamp(age / 0.11));
              var nx0 = -Math.sin(ca0) * (b0 % 2 === 0 ? 5.6 : 3.0) * sK * fk;
              var ny0 = Math.cos(ca0) * (b0 % 2 === 0 ? 5.6 : 3.0) * sK * fk;
              p.poly([[u.x + nx0 * 1.35, u.y + ny0 * 1.35], [u.x + Math.cos(ca0) * (cl0 + 2), u.y + Math.sin(ca0) * (cl0 + 2)], [u.x - nx0 * 1.35, u.y - ny0 * 1.35]], pal[0], fk * 0.75);
              p.poly([[u.x + nx0, u.y + ny0], [u.x + Math.cos(ca0) * cl0, u.y + Math.sin(ca0) * cl0], [u.x - nx0, u.y - ny0]], b0 % 2 === 0 ? WHITE : pal[2], fk);
            }
            p.ring(u.x, u.y, unitR * (0.3 + 1.42 * ease.outCubic(q)), 5.4 * fk, q < 0.25 ? WHITE : pal[2], fk);
            p.ring(u.x, u.y, unitR * (0.18 + 0.92 * ease.outCubic(q)), 3.2 * fk, pal[3], fk * 0.95);
          } else if (variant === 1) {
            // 变体 1 · 裁决十字裂空（巨幅赤金十字光刃 + 四向金雷电弧）
            var cr1 = unitR * 1.55 * ease.outExpo(clamp(age / 0.11));
            p.beam(u.x - cr1, u.y, u.x + cr1, u.y, 9.0 * fk * sK, function (uu, vv) { return vv < 0.36 ? WHITE : (vv < 0.72 ? pal[3] : pal[1]); }, fk);
            p.beam(u.x, u.y - cr1 * 0.88, u.x, u.y + cr1 * 0.88, 9.0 * fk * sK, function (uu, vv) { return vv < 0.36 ? WHITE : (vv < 0.72 ? pal[3] : pal[1]); }, fk);
            p.circle(u.x, u.y, Math.max(3, unitR * 0.42 * (1 - q * 0.75)), q < 0.35 ? WHITE : pal[3], fk);
            for (var lb = 0; lb < bolts.length; lb++) {
              strokeBolt(p, bolts[lb], fk, pal, 0.9 * sK);
            }
            p.ring(u.x, u.y, unitR * (0.28 + 1.25 * ease.outCubic(q)), 4.4 * fk, pal[1], fk * 0.95);
          } else {
            // 变体 2 · 龙鸣重击震环（三层嵌套爆环 + 10 道放射速度线）
            p.ring(u.x, u.y, unitR * (0.35 + 1.5 * ease.outCubic(q)), 5.8 * fk, pal[1], fk * 0.95);
            p.ring(u.x, u.y, unitR * (0.24 + 1.08 * ease.outCubic(q)), 4.2 * fk, pal[2], fk * 0.95);
            p.ring(u.x, u.y, unitR * (0.14 + 0.68 * ease.outCubic(q)), 3.0 * fk, WHITE, fk);
            for (var sl = 0; sl < 10; sl++) {
              var sla = (sl * TAU) / 10 + 0.12;
              var rIn = unitR * (0.42 + 0.35 * q);
              var rOut = unitR * (1.05 + 0.65 * ease.outCubic(q));
              p.beam(u.x + Math.cos(sla) * rIn, u.y + Math.sin(sla) * rIn, u.x + Math.cos(sla) * rOut, u.y + Math.sin(sla) * rOut, (sl % 2 === 0 ? 3.2 : 2.0) * fk * sK, sl % 2 === 0 ? WHITE : pal[3], fk * 0.92);
            }
            if (age < 0.18) flare(p, u.x, u.y, unitR * 1.2 * (1 - age / 0.18), 1 - age / 0.18, pal);
          }
          p.glow(u.x, u.y, unitR * 1.75, pal[2], 0.72 * fk);
        }
        ps.draw(p, 'front');
      },
    };
  }

  // =========================================================================
  // 1~6. 普攻六式随机招式（起手突刺轨迹 + 大尺度高对比兵刃 + 五态结算联动）
  // =========================================================================
  var BASICS = [
    { id: 'basic.slash-1', alias: 'slash-down', name: '普攻·断岳斜劈', glyph: '劈', mode: 'downArc', accent: '#f59e0b', mid: '#fde047', dark: '#271206', sub: '普攻第一式 · 墨金大弯月斜劈' },
    { id: 'basic.slash-2', alias: 'slash-up', name: '普攻·惊鸿逆撩', glyph: '撩', mode: 'upArc', accent: '#38bdf8', mid: '#bae6fd', dark: '#082f49', sub: '普攻第二式 · 寒锋弯月上挑' },
    { id: 'basic.thrust-3', alias: 'thrust', name: '普攻·穿云疾刺', glyph: '刺', mode: 'thrust', accent: '#facc15', mid: '#fef08a', dark: '#2e1a05', sub: '普攻第三式 · 实体破风螺旋刺' },
    { id: 'basic.sweep-4', alias: 'sweep', name: '普攻·残月横扫', glyph: '扫', mode: 'sweep', accent: '#22d3ee', mid: '#a5f3fc', dark: '#083344', sub: '普攻第四式 · 广域残月大横斩' },
    { id: 'basic.cross-5', alias: 'cross', name: '普攻·双绝交错', glyph: '绝', mode: 'cross', accent: '#fb923c', mid: '#fde047', dark: '#2e0d04', sub: '普攻第五式 · 交叉双月绝斩' },
    { id: 'basic.wave-6', alias: 'crescent-wave', name: '普攻·裂空斩波', glyph: '波', mode: 'wave', accent: '#a78bfa', mid: '#e9d5ff', dark: '#1e1038', sub: '普攻第六式 · 飞驰弯月剑气波' },
  ];

  function createBasicAttackInstance(env, spec, outcomeOpts) {
    var opts = outcomeOpts || {};
    var isHit = opts.hit !== false;
    var isCrit = isHit && !!opts.crit;
    var isBroken = isHit && !!opts.broken;
    var isParried = isHit && !!opts.parried && !isBroken;
    var accentCol = isCrit ? '#f59e0b' : (isBroken ? '#ef4444' : (isParried ? '#2dd4bf' : (isHit ? spec.accent : '#94a3b8')));
    var darkCol = isCrit ? '#3b0712' : (isBroken ? '#2a0407' : (isParried ? '#042f2e' : (isHit ? spec.dark : '#0f172a')));
    var C = fit([darkCol, accentCol, isHit ? spec.mid : '#cbd5e1', '#ffffff'], 4);
    var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.92 : 1.12;
    var unitR = Math.max(26, Math.min(50, Math.max(u.w || 34, u.h || 44) * 0.62)) * sK;
    var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[2], C[1]] });

    // 组合结算反馈实例（未命中 / 破招 / 被化解 / 暴击 / 普通命中；若同时破招+暴击则双层叠加！）
    var outcomes = [];
    var hitDelay = spec.mode === 'wave' ? 0.11 : 0.06;
    if (!isHit) {
      outcomes.push(createOutcomeFeedback('miss', env, opts.resultVariant, hitDelay));
    } else {
      if (isBroken) outcomes.push(createOutcomeFeedback('break', env, opts.resultVariant, hitDelay));
      if (isParried) outcomes.push(createOutcomeFeedback('parry', env, opts.resultVariant, hitDelay));
      if (isCrit) outcomes.push(createOutcomeFeedback('crit', env, opts.resultVariant, hitDelay + (isBroken ? 0.03 : 0)));
      if (!isBroken && !isParried && !isCrit) {
        outcomes.push(createOutcomeFeedback('hit', env, opts.resultVariant, hitDelay));
      }
    }

    var totalDur = Math.min(0.56, Math.max(0.46, outcomes.reduce(function (m, it) { return Math.max(m, it.duration); }, 0.46)));
    var t = 0, sent = false;

    return {
      duration: totalDur,
      countParticles: function () {
        var c = ps.list.length;
        for (var i = 0; i < outcomes.length; i++) c += outcomes[i].countParticles();
        return c;
      },
      update: function (dt) {
        t += dt;
        if (!sent && t >= hitDelay) {
          sent = true;
          if (isHit) {
            env.hit({
              casterAction: 'attack',
              casterId: o.id,
              stop: isCrit ? 0.032 : 0.018,
              shake: isCrit ? 0.2 : 0.1,
              amp: isCrit ? 5.0 : 2.8,
              targetIds: [u.id],
              skin: isCrit ? 'crit' : 'gold',
              damage: Math.round(145 + R.range(-10, 20)),
              crit: isCrit,
            });
          }
          var sparkCnt = isHit ? 28 : 12;
          for (var i = 0; i < sparkCnt; i++) {
            var a = (dir > 0 ? 0 : Math.PI) + R.range(-1.3, 1.3), sp = R.range(85, 290) * sK;
            ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 28, R.range(0.12, 0.28), R.pick([WHITE, C[2], C[1]]), R.range(1.0, 1.8));
          }
        }
        ps.update(dt);
        for (var oi = 0; oi < outcomes.length; oi++) outcomes[oi].update(dt);
      },
      drawBack: function (p) {
        ps.draw(p, 'back');
        for (var oi = 0; oi < outcomes.length; oi++) outcomes[oi].drawBack(p);
      },
      draw: function (p) {
        // 1) 攻方→目标凌厉起手掠光（0.00 ~ 0.18s，让普攻来源与落点一目了然！）
        if (t < 0.2) {
          drawStrikeApproach(p, o, u, dir, clamp(t / 0.11), C, 1 - smooth(0.09, 0.2, t), sK, !isHit);
        }

        // 2) 目标处大尺度高对比招式挥击（未命中时自动偏斜至侧上方挥空）
        var ux = isHit ? u.x : u.x + dir * 14 * sK;
        var uy = isHit ? u.y : u.y - 18 * sK;
        var slashAlphaScale = isHit ? 1.0 : 0.72;

        if (spec.mode === 'wave') {
          // 裂空斩波：攻方身前飞驰弯月剑气直劈目标！
          if (t < 0.38) {
            var wq = ease.outQuad(clamp(t / 0.14));
            var wf = (1 - smooth(0.18, 0.38, t)) * slashAlphaScale;
            var wx = (o.frontX !== undefined ? o.frontX : o.x) + (ux - (o.frontX !== undefined ? o.frontX : o.x)) * wq;
            var wy = o.y + (uy - o.y) * wq;
            drawSlashArc(p, wx - dir * 10 * sK, wy, unitR * 0.88, 10.5 * sK, dir > 0 ? -1.15 : Math.PI - 1.15, dir > 0 ? 1.15 : Math.PI + 1.15, 0.85, C, wf);
            drawSlashArc(p, wx - dir * 20 * sK, wy, unitR * 0.72, 6.2 * sK, dir > 0 ? -0.95 : Math.PI - 0.95, dir > 0 ? 0.95 : Math.PI + 0.95, 0.85, C, wf * 0.55);
          }
        } else if (t >= 0.02 && t < 0.4) {
          var age = t - 0.02;
          var fk = (1 - smooth(0.18, 0.38, age)) * slashAlphaScale;
          var pr = ease.outCubic(clamp(age / 0.13));
          if (spec.mode === 'thrust') {
            var sx = ux - dir * unitR * 1.15, ex = ux + dir * unitR * 0.55;
            var cx = sx + (ex - sx) * pr;
            p.beam(sx, uy, cx, uy, 6.5 * fk * sK, function (uu, vv) { return vv < 0.35 ? WHITE : (vv < 0.75 ? C[1] : C[0]); }, fk * 0.85);
            drawPixelSword(p, cx, uy, unitR * 1.25, dir > 0 ? 0 : Math.PI, C, fk, 1.15);
            for (var rr = 0; rr < 3; rr++) {
              var rx = ux - dir * (unitR * 0.45 - rr * unitR * 0.36);
              p.ring(rx, uy, (7 + unitR * 0.42 * pr) * (1 - rr * 0.14), 2.4 * fk, rr === 0 ? WHITE : C[1], fk * 0.9);
            }
          } else if (spec.mode === 'downArc') {
            drawSlashArc(p, ux - dir * unitR * 0.25, uy + 4 * sK, unitR * 0.96, 11.5 * sK, dir > 0 ? -1.55 : -1.6, dir > 0 ? 1.05 : -4.2, pr, C, fk);
          } else if (spec.mode === 'upArc') {
            drawSlashArc(p, ux - dir * unitR * 0.25, uy - 2 * sK, unitR * 0.96, 11.0 * sK, dir > 0 ? 1.45 : 1.7, dir > 0 ? -1.2 : 4.35, pr, C, fk);
          } else if (spec.mode === 'sweep') {
            drawSlashArc(p, ux - dir * unitR * 0.32, uy, unitR * 1.14, 12.5 * sK, dir > 0 ? -1.28 : 1.88, dir > 0 ? 1.28 : 4.44, pr, C, fk);
            drawSlashArc(p, ux - dir * unitR * 0.42, uy, unitR * 0.9, 6.5 * sK, dir > 0 ? -1.1 : 2.05, dir > 0 ? 1.1 : 4.25, pr, C, fk * 0.55);
          } else {
            drawSlashArc(p, ux - dir * 8 * sK, uy, unitR * 0.96, 11.0 * sK, -1.55, 1.0, pr, C, fk);
            drawSlashArc(p, ux + dir * 8 * sK, uy, unitR * 0.96, 11.0 * sK, 1.55, 4.1, ease.outCubic(clamp((age - 0.04) / 0.13)), C, fk);
          }
          if (isHit && age < 0.15) flare(p, ux, uy, unitR * 0.72 * (1 - age / 0.15), 1 - age / 0.15, C);
        }

        // 3) 叠加精准结算演出（普通命中 / 未命中 / 破招 / 被化解 / 暴击）
        for (var oi = 0; oi < outcomes.length; oi++) outcomes[oi].draw(p);
        ps.draw(p, 'front');
      },
    };
  }

  BASICS.forEach(function (spec) {
    FX.register({
      id: spec.id,
      category: 'feedback',
      name: spec.name,
      subtitle: spec.sub,
      element: 'metal',
      elementLabel: '普攻招式',
      targetMode: 'single',
      glyph: spec.glyph,
      accent: spec.accent,
      tags: ['攻方起手轨迹', '高对比大弯月刀锋', '清脆受击火星'],
      desc: spec.sub + '：攻方起手掠光直贯目标，大尺度暗底亮刃像素刀锋与受击打击爆发。',
      duration: 0.48,
      create: function (env) {
        return createBasicAttackInstance(env, spec, env.extra || { hit: true });
      },
    });
  });

  // =========================================================================
  // 6. 妖兽·扑咬（血盆弧形巨口 + 上下两排锐利三角形白骨獠牙轰然合咬喷血！）
  // =========================================================================
  FX.register({
    id: 'monster.bite',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·扑咬',
    subtitle: '怪物外功 · 血盆弧口尖锐獠牙合咬',
    element: 'none',
    elementLabel: '妖兽扑咬',
    targetMode: 'single',
    glyph: '咬',
    accent: '#ef4444',
    tags: ['血盆弧形上下颌', '实体白骨三角獠牙', '合咬猩红血雾'],
    desc: '妖兽猛扑张开血盆大口，上下两排锋利锯齿白骨獠牙轰然咬合撕裂我方主目标！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#2e050a', '#991b1b', '#ef4444', '#fca5a5', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
      var t = 0, sent = false;
      function drawJaw(p, cx, cy, sign, gap, alpha) {
        // sign = -1 上颌, +1 下颌
        var jawW = 24 * sK;
        var prev = null;
        for (var i = -3; i <= 3; i++) {
          var q = i / 3;
          var gx = cx + q * jawW;
          var gy = cy + sign * (gap + (1 - q * q) * 8 * sK);
          if (prev) p.beam(prev[0], prev[1], gx, gy, 3.2 * sK, C[2], alpha);
          prev = [gx, gy];
          // 锯齿尖锐三角形白骨獠牙（犬齿最长！）
          if (i >= -2 && i <= 2) {
            var toothH = (Math.abs(i) === 1 ? 15 : i === 0 ? 10 : 11) * sK;
            var toothW = (Math.abs(i) === 1 ? 4.2 : 3.2) * sK;
            p.poly([[gx - toothW, gy], [gx + toothW, gy], [gx, gy - sign * toothH]], Math.abs(i) === 1 ? WHITE : C[3], alpha);
            p.line(gx - toothW * 0.5, gy, gx, gy - sign * toothH, WHITE, alpha);
          }
        }
      }
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.12) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.03, shake: 0.2, amp: 4.8, targetIds: [u.id], skin: 'burn', damage: Math.round(240 + R.range(-15, 25)), badge: '妖兽扑咬' });
            for (var i = 0; i < 58; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 310) * sK;
              ps.spawn(P.SPARK, u.x + R.range(-8, 8), u.y + R.range(-6, 6), Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          if (t < 0.42) {
            var q = clamp(t / 0.12), fk = t > 0.18 ? 1 - (t - 0.18) / 0.24 : 1;
            var gap = (22 - 19 * ease.inQuad(q)) * sK;
            drawJaw(p, u.x, u.y, -1, gap, fk);
            drawJaw(p, u.x, u.y, 1, gap, fk);
            if (t >= 0.12 && t < 0.28) flare(p, u.x, u.y, 32 * sK * (1 - (t - 0.12) / 0.16), 1 - (t - 0.12) / 0.16, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 7. 妖兽·赤乌焚息（宽扇形滚滚烈焰龙息洪流横扫我方全阵 + 全阵真火舌！）
  // =========================================================================
  FX.register({
    id: 'monster.flame-breath',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·赤乌焚息',
    subtitle: '怪物术法 · 宽扇形滚滚龙息焚全阵',
    element: 'fire',
    elementLabel: '赤乌焚息',
    targetMode: 'allEnemies',
    glyph: '息',
    accent: '#f97316',
    tags: ['宽扇形立体龙息洪流', '全阵翻滚烈焰火球', '全员脚下真火舌'],
    desc: '赤乌魔鸦振翅狂喷宽扇形灼热龙息火浪，炽白核心夹滚滚烈焰彻底淹没我方全体阵地！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget;
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (t < 0.36 && R.chance(210 * dt)) {
            var targetY = R.range(tb.headY - 8, tb.footY + 6);
            var dx = tb.cx - o.frontX, dy = targetY - o.y;
            ps.spawn(P.FIRE, o.frontX, o.y, dx * 4.2 + R.range(-35, 35), dy * 4.2 + R.range(-30, 30), R.range(0.18, 0.32), 0, R.range(4.2, 7.6) * sK, 0, PF.SMOKES);
          }
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, shake: 0.22, amp: 5.0, targetIds: allT.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(255 + R.range(-15, 25)), badge: '赤乌焚息' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.4, F[3], 0.82, 0.3);
            for (var i = 0; i < 72; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(85, 280) * sK;
              ps.spawn(P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.14) {
            var fk = 1 - smooth(0.32, 0.58, t);
            for (var i = 0; i < allT.length; i++) {
              var h = allT[i];
              scorchFloor(p, h.x, h.footY, 22 * sK, fk, fk, 4);
              drawFlame(p, h.x, h.footY + 2, 5.5 * sK, 24 * sK, F, t * 22 + i * 2, fk * 0.92, i + 1);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 宽扇形立体翻卷龙息洪流（有机起伏波浪边缘 + 三层外红/中橙/白热核，绝无生硬几何三角感！）
          if (t < 0.46) {
            var fk = 1 - smooth(0.26, 0.46, t), pr = ease.outQuad(clamp(t / 0.14));
            var tx = o.frontX + (tb.cx - o.frontX) * pr;
            var yTop = o.y + (tb.headY - 10 * sK - o.y) * pr;
            var yBot = o.y + (tb.footY + 8 * sK - o.y) * pr;
            var layers = [
              { spread: 1.0, col: F[2], a: 0.76, amp: 5.5 * sK, ph: 0 },
              { spread: 0.68, col: F[4], a: 0.82, amp: 4.0 * sK, ph: 2.1 },
              { spread: 0.34, col: F[6], a: 0.88, amp: 2.5 * sK, ph: 4.2 },
            ];
            for (var li = 0; li < layers.length; li++) {
              var ly = layers[li], topPts = [], botPts = [], segs = 10;
              var curTop = tb.cy + (yTop - tb.cy) * ly.spread;
              var curBot = tb.cy + (yBot - tb.cy) * ly.spread;
              for (var si = 0; si <= segs; si++) {
                var u = si / segs;
                var px = o.frontX + (tx - o.frontX) * u;
                var wave1 = Math.sin(u * 13 - t * 38 + ly.ph) * ly.amp * Math.sqrt(u);
                var wave2 = Math.cos(u * 11 - t * 34 + ly.ph + 1.4) * ly.amp * Math.sqrt(u);
                var pyT = (o.y - 2.5 * sK * ly.spread) + (curTop - (o.y - 2.5 * sK * ly.spread)) * u + wave1;
                var pyB = (o.y + 2.5 * sK * ly.spread) + (curBot - (o.y + 2.5 * sK * ly.spread)) * u + wave2;
                topPts.push([px, pyT]);
                botPts.unshift([px, pyB]);
              }
              // 前沿火焰喷涌锯齿舌尖
              var frontEdge = [];
              for (var fi = 1; fi < 6; fi++) {
                var fu = fi / 6;
                var fpy = curTop + (curBot - curTop) * fu;
                var jut = (Math.sin(fu * 16 - t * 44 + ly.ph) * 0.5 + 0.5) * 10 * sK * ly.spread * pr;
                frontEdge.push([tx + (tx >= o.frontX ? 1 : -1) * jut, fpy]);
              }
              p.poly(topPts.concat(frontEdge, botPts), ly.col, fk * ly.a);
            }
            p.disc(o.frontX, o.y, 7 * sK * fk, WHITE, fk);
            p.glow(o.frontX, o.y, 18 * sK, F[4], 0.45 * fk);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 8. 妖兽·巨猿震击（三道弯月血爪弧痕斜撕 + 震飞岩砾）
  // =========================================================================
  FX.register({
    id: 'monster.claw',
    category: 'feedback',
    casterIsEnemy: true,
    name: '妖兽·巨猿震击',
    subtitle: '怪物外功 · 三道弯弧血爪撕裂',
    element: 'none',
    elementLabel: '巨猿重爪',
    targetMode: 'single',
    glyph: '爪',
    accent: '#fb923c',
    tags: ['三道弯月血爪弧痕', '血金火花崩飞', '敌方重击'],
    desc: '魔化巨猿怒挥三道弯曲尖锐的猩红金边巨爪弧痕狠狠斜撕我方主目标，震起碎砾与火星！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#2e0806', '#b91c1c', '#f97316', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.032, shake: 0.22, amp: 5.2, targetIds: [u.id], skin: 'burn', damage: Math.round(300 + R.range(-18, 30)), crit: true, badge: '巨猿重爪' });
            for (var i = 0; i < 60; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 340) * sK;
              ps.spawn(i % 3 === 0 ? P.GRIT : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.14, 0.34), R.pick([WHITE, C[3], C[2]]), 2.0);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          if (t >= 0.04 && t < 0.4) {
            var age = t - 0.04, fk = 1 - smooth(0.16, 0.36, age), pr = ease.outExpo(clamp(age / 0.07));
            for (var c = -1; c <= 1; c++) {
              drawCurvedClaw(p, u.x + c * 9 * sK, u.y + c * 5 * sK, (56 - Math.abs(c) * 8) * sK, 10 * sK, 2.32, (7.5 - Math.abs(c) * 1.4) * sK, pr, C, fk);
            }
            if (age < 0.14) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 9. 特质·蓄意爆发（坍缩吸光 → 八芒白金真伤裂星核爆 + 全阵次要目标冲击十字波）
  // =========================================================================
  FX.register({
    id: 'trait.xuyi',
    category: 'feedback',
    name: '特质·蓄意爆发',
    subtitle: '灵阶特质 · 坍缩八芒裂星真伤+全阵溅射',
    element: 'none',
    elementLabel: '蓄意真伤',
    targetMode: 'allEnemies',
    glyph: '蓄',
    accent: '#fef08a',
    tags: ['瞬时坍缩吸光', '八芒炽白真伤裂星', '全阵物理溅射波'],
    desc: '积伤满溢反击：瞬间吸光坍缩后于主目标轰然炸开炽白鎏金八芒真伤裂星，赤金物理震波溅射扫碎敌方全阵！',
    duration: 0.58,
    create: function (env) {
      var G = fit(['#2e1604', '#b45309', '#f59e0b', '#fef08a', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.1;
      var maxR = Math.max(48 * sK, Math.hypot(tb.halfW, tb.halfH) + 26 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, G[3], G[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.1) {
            hit1 = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.04, shake: 0.28, amp: 6.4, targetIds: [primary.id], skin: 'crit', damage: Math.round(680 + R.range(-30, 55)), crit: true, badge: '蓄意·真伤裂星' });
            lights.add(primary.x, primary.y, 92 * sK, WHITE, 0.96, 0.28);
            for (var i = 0; i < 88; i++) {
              var h = i < 52 ? primary : allT[i % allT.length], a = R.range(0, TAU), sp = R.range(130, 440) * sK;
              ps.spawn(i % 3 === 0 ? P.STAR : P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.16, 0.38), R.pick([WHITE, G[3], G[2]]), R.range(1.0, 2.4));
            }
          }
          if (!hit2 && secs.length && t >= 0.18) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'gold', damage: Math.round(320 + R.range(-18, 30)), badge: '蓄意物理溅射' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.12) unlight(p, primary.x, primary.y, 38 * sK * (t / 0.12), 0.72);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.11s 向心坍缩蓄势
          if (t < 0.12) {
            var q = 1 - t / 0.12;
            p.ring(primary.x, primary.y, (6 + 34 * q) * sK, 2.8, G[3], 1);
          }
          if (t >= 0.1) {
            var age = t - 0.1, u = clamp(age / 0.44), fk = 1 - u;
            // 八芒实体白金裂星爆刃！
            for (var b = 0; b < 8; b++) {
              var a = (b * TAU) / 8 + 0.2, len = (b % 2 === 0 ? 46 : 28) * sK * ease.outExpo(clamp(age / 0.12));
              var ex = primary.x + Math.cos(a) * len, ey = primary.y + Math.sin(a) * len;
              var nx = -Math.sin(a) * (b % 2 === 0 ? 4.5 : 2.5) * sK * fk, ny = Math.cos(a) * (b % 2 === 0 ? 4.5 : 2.5) * sK * fk;
              p.poly([[primary.x + nx, primary.y + ny], [ex, ey], [primary.x - nx, primary.y - ny]], b % 2 === 0 ? WHITE : G[3], fk);
            }
            p.ring(primary.x, primary.y, (8 + maxR * ease.outCubic(u)) * sK, 5.2 * fk, u < 0.25 ? WHITE : G[3], fk);
            // 次要目标独立赤金冲击十字与震环
            for (var si = 0; si < secs.length; si++) {
              var s = secs[si];
              if (age > 0.06 && age < 0.36) {
                var sf = 1 - (age - 0.06) / 0.3;
                p.ring(s.x, s.y, (5 + 24 * (1 - sf)) * sK, 2.6 * sf, G[2], sf);
                sparkle(p, s.x, s.y, 12 * sK * sf, WHITE, G[2], sf);
              }
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 10. 特质·燃烧跳伤（轻快干脆无震屏 · 胸口两簇摇曳噬魂真火舌）
  // =========================================================================
  FX.register({
    id: 'trait.ranhun',
    category: 'feedback',
    name: '特质·燃烧跳伤',
    subtitle: '持续火伤 DoT · 轻快双簇真火舌',
    element: 'fire',
    elementLabel: '燃烧DoT',
    targetMode: 'single',
    glyph: '烧',
    accent: '#fb923c',
    tags: ['轻快跳伤无震屏', '双簇噬魂真火舌', '上飘红金余烬'],
    desc: '每秒持续燃烧 DoT：无暗幕不震屏，目标胸口轻快窜起两簇橙红真火舌与余烬！',
    duration: 0.44,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 7), R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.86 : 1.05;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, F[5], F[3], F[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.44,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.04) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'burn', damage: Math.round(145 + R.range(-10, 18)), badge: '燃烧' });
            for (var i = 0; i < 32; i++) {
              ps.spawn(i % 2 ? P.EMBER : P.SPARK, u.x + R.range(-10, 10), u.y + R.range(-8, 10), R.range(-48, 48), -R.range(48, 135) * sK, R.range(0.16, 0.34), F[3], 1.5);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          var fk = 1 - smooth(0.24, 0.44, t);
          drawFlame(p, u.x - 4 * sK, u.y + 8 * sK, 5.2 * sK, 20 * sK, F, t * 24, fk, 1);
          drawFlame(p, u.x + 5 * sK, u.y + 10 * sK, 4.2 * sK, 16 * sK, F, t * 26 + 2, fk * 0.9, 2);
          p.glow(u.x, u.y, 20 * sK, F[3], 0.28 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 11. 追忆装备·恶雷（伥虎镇魂佩：暴击触发木属性青黑恶雷劈落！）
  // =========================================================================
  FX.register({
    id: 'equip.elei',
    category: 'feedback',
    name: '装备·恶雷(镇魂佩)',
    subtitle: '追忆装备触发 · 暴击降青黑恶雷',
    element: 'wood',
    elementLabel: '恶雷被动',
    targetMode: 'single',
    glyph: '恶',
    accent: '#4ade80',
    tags: ['伥虎镇魂佩触发', '青黑锯齿狂雷', '100%AD+50%AP木伤'],
    desc: '伥虎镇魂佩【恶雷】：暴击时引动青黑煞雷自穹顶直劈主目标（5s 冷却，100% 物攻 + 50% 术攻木系术法伤害）！',
    duration: 0.52,
    create: function (env) {
      var C = fit(['#051910', '#14532d', '#22c55e', '#bef264', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var topY = Math.max(6, u.headY - 68 * sK);
      var b1 = zigzag(R, u.x, topY, u.x, u.footY, 0.22, 0.38);
      var b2 = zigzag(R, u.x - 10 * sK, topY + 12, u.x + 12 * sK, u.footY - 2, 0.34, 0.46);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.52,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.06) {
            sent = true;
            env.hit({ stop: 0.028, shake: 0.18, amp: 4.5, targetIds: [u.id], skin: 'lightning', damage: Math.round(310 + R.range(-18, 30)), crit: true, badge: '镇魂佩·恶雷' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 320) * sK;
              ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.32));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.06) scorchFloor(p, u.x, u.footY, 28 * sK, 1 - clamp((t - 0.06) / 0.44), 1 - clamp((t - 0.06) / 0.44), 5);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.05 && t < 0.46) {
            var age = t - 0.05, fk = 1 - age / 0.41;
            strokeBolt(p, b1, 3.8 * fk * sK, C, fk);
            strokeBolt(p, b2, 2.2 * fk * sK, C, fk * 0.85);
            band(p, u.x, u.footY, (10 + 30 * ease.outCubic(age / 0.41)) * sK, 0.22, 4.0 * fk, fk, C, null, age < 0.06);
            if (age < 0.14) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 12. 追忆装备·星陨（星陨镇灵冠：开战 10s 天降全敌阵烈焰巨陨星 + 燃烧！）
  // =========================================================================
  FX.register({
    id: 'equip.xingyun',
    category: 'feedback',
    name: '装备·星陨(镇灵冠)',
    subtitle: '追忆装备触发 · 10秒天降全阵火陨星',
    element: 'fire',
    elementLabel: '星陨被动',
    targetMode: 'allEnemies',
    glyph: '陨',
    accent: '#f97316',
    tags: ['星陨镇灵冠触发', '实体灼热陨石天降', '全敌火物伤+燃烧'],
    desc: '星陨镇灵冠【星陨】：开战 10 秒瞬间引落灼热燃烧巨陨石轰砸敌方全体（200% AD + 100% AP 火物理并施加燃烧）！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var sx = tb.cx - 56 * sK, sy = Math.max(4, tb.headY - 62 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.16) {
            hit1 = true;
            env.hit({ stop: 0.038, shake: 0.26, amp: 6.0, targetIds: [primary.id], skin: 'burn', damage: Math.round(520 + R.range(-25, 45)), crit: true, badge: '镇灵冠·星陨' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.5, F[3], 0.92, 0.32);
            for (var i = 0; i < 88; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(100, 360) * sK;
              ps.spawn(i % 3 === 0 ? P.FIRE : P.SPARK, h.x, h.y, Math.cos(a) * sp, Math.sin(a) * sp - 70, R.range(0.18, 0.4), 0, R.range(3, 6) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(350 + R.range(-18, 30)), badge: '星陨焚身' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.16) {
            var fk = 1 - smooth(0.32, 0.58, t);
            scorchFloor(p, tb.cx, tb.footY, Math.max(38, tb.halfW + 16) * sK, fk, fk, 6);
            for (var i = 0; i < allT.length; i++) drawFlame(p, allT[i].x, allT[i].footY + 2, 5.5 * sK, 22 * sK, F, t * 22 + i, fk, i + 1);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.18s：巨大刻面炽焰陨星斜掠砸向全阵中心！
          if (t < 0.2) {
            var q = ease.inQuad(clamp(t / 0.16)), af = t > 0.16 ? 1 - (t - 0.16) / 0.04 : 1;
            var mx = sx + (tb.cx - sx) * q, my = sy + (tb.cy - sy) * q;
            p.beam(sx, sy, mx, my, 14 * sK * af, function (uu, vv) { return vv < 0.4 ? WHITE : vv < 0.72 ? F[5] : F[2]; }, af * 0.9);
            // 实体不规则灼热陨石块
            var r = 13 * sK;
            p.poly([[mx - r, my], [mx - r * 0.5, my - r * 0.9], [mx + r * 0.6, my - r * 0.7], [mx + r, my + r * 0.2], [mx + r * 0.3, my + r * 0.95], [mx - r * 0.6, my + r * 0.75]], F[1], af);
            p.circle(mx + 2, my + 2, r * 0.62, F[4], af);
            p.disc(mx + 3, my + 3, r * 0.32, WHITE, af);
          }
          if (t >= 0.16) {
            var age = t - 0.16, u = clamp(age / 0.42), fk = 1 - u;
            var maxR = Math.max(46 * sK, Math.hypot(tb.halfW, tb.halfH) + 22 * sK);
            p.ring(tb.cx, tb.cy, (10 + maxR * ease.outCubic(u)) * sK, 5.2 * fk, u < 0.25 ? WHITE : F[4], fk);
            if (age < 0.18) flare(p, tb.cx, tb.cy, 44 * sK * (1 - age / 0.18), 1 - age / 0.18, F);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 13. 通用暴击爆裂反馈（八芒白金极光十字星刃 + 双重冲击波环 + 顿帧震屏）
  // =========================================================================
  FX.register({
    id: 'feedback.crit',
    category: 'feedback',
    name: '反馈·通用暴击爆裂',
    subtitle: '通用打击反馈 · 八芒白金极光刃星',
    element: 'metal',
    elementLabel: '暴击反馈',
    targetMode: 'single',
    glyph: '暴',
    accent: '#ffef9f',
    tags: ['立体八芒白金刃星', '双重极速震环', '顿帧震屏跳大字'],
    desc: '通用暴击爆裂反馈：骤绽立体八芒白金极光刃星 + 双重冲击波环 + 顿帧震屏与大字！',
    duration: 0.52,
    create: function (env) {
      var ex = env.extra || {};
      return createOutcomeFeedback('crit', env, ex.resultVariant, 0);
    },
  });

  // =========================================================================
  // 13b. 演武画廊可独立点播的未命中 / 破招 / 被化解三态演示条目
  // =========================================================================
  FX.register({
    id: 'feedback.miss',
    category: 'feedback',
    name: '反馈·闪避未命中',
    subtitle: '普攻未命中 · 身法残影 / 掠空斩偏 / 轻烟遁步三式随机',
    element: 'water',
    elementLabel: '闪避反馈',
    targetMode: 'single',
    glyph: '闪',
    accent: '#38bdf8',
    tags: ['身法双残影', '掠空斩偏风纹', '轻烟遁步'],
    desc: '攻击未命中/被闪避时在 3 种随机身法与掠空风纹像素演出中自动切换。',
    duration: 0.48,
    create: function (env) {
      var ex = env.extra || {};
      return createBasicAttackInstance(env, BASICS[(env.seed | 0) % BASICS.length], { hit: false, resultVariant: ex.resultVariant });
    },
  });

  FX.register({
    id: 'feedback.break',
    category: 'feedback',
    name: '反馈·强破架势（破招）',
    subtitle: '破招打击 · 碎甲崩盾 / 裂星贯破 / 断刃重震三式随机',
    element: 'fire',
    elementLabel: '破招反馈',
    targetMode: 'single',
    glyph: '破',
    accent: '#ef4444',
    tags: ['碎盾飞片', '六向裂星', '猩红重震'],
    desc: '触发破招时在碎甲崩盾、裂星贯破与断刃重震 3 种霸道赤红碎防特效中随机切换。',
    duration: 0.52,
    create: function (env) {
      var ex = env.extra || {};
      return createBasicAttackInstance(env, BASICS[(env.seed | 0) % BASICS.length], { hit: true, broken: true, resultVariant: ex.resultVariant });
    },
  });

  FX.register({
    id: 'feedback.parry',
    category: 'feedback',
    name: '反馈·拆招化解（格挡）',
    subtitle: '被化解 · 青玉六角御盾 / 太极卸力 / 兵刃弹反三式随机',
    element: 'wood',
    elementLabel: '化解反馈',
    targetMode: 'single',
    glyph: '化',
    accent: '#2dd4bf',
    tags: ['青玉八卦御盾', '太极双鱼卸力', '兵刃弹反火花'],
    desc: '攻击被化解/拆招时在青玉六角御盾、太极卸力旋涡与兵刃交锋弹反 3 种随机演出中切换。',
    duration: 0.5,
    create: function (env) {
      var ex = env.extra || {};
      return createBasicAttackInstance(env, BASICS[(env.seed | 0) % BASICS.length], { hit: true, parried: true, resultVariant: ex.resultVariant });
    },
  });

  // =========================================================================
  // 14. 败退魂散 & 金碧重生光柱（前段碎魂上升幽灵微团 → 后段金碧圣莲重聚复苏！）
  // =========================================================================
  FX.register({
    id: 'feedback.defeat',
    category: 'feedback',
    name: '反馈·败退魂散&重生',
    subtitle: '生死演出 · 幽魂碎散与金莲重聚',
    element: 'none',
    elementLabel: '生死反馈',
    targetMode: 'single',
    glyph: '生',
    accent: '#94a3b8',
    tags: ['灰白幽魂碎升', '金碧重生大仙莲', '贯天复苏圣柱'],
    desc: '演示单位败退魂散（灰白幽魂碎片缓缓升空消散）及随后的金碧九瓣圣莲重聚复苏演出！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#0f172a', '#475569', '#cbd5e1', '#4ade80', '#fde047', '#ffffff'], 6);
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[2], C[3], C[4]] });
      var t = 0, sent = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.05) {
            sent = true;
            env.hit({ targetIds: [u.id], skin: 'void', badge: '败退魂散 → 复苏', defeatDemo: true });
            for (var i = 0; i < 68; i++) {
              ps.spawn(i % 2 ? P.SMOKE : P.STAR, u.x + R.range(-16, 16) * sK, u.y + R.range(-20, 20), R.range(-38, 38), -R.range(48, 160) * sK, R.range(0.24, 0.46), i % 3 === 0 ? C[3] : C[2], R.range(1.2, 4.2) * sK);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t > 0.24) {
            var rk = 1 - smooth(0.42, 0.58, t);
            drawPixelLotus(p, u.x, u.footY - 2, 26 * sK, 9.5 * sK, 8, t * 2.5, H, rk, ease.outBack(clamp((t - 0.24) / 0.14)));
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.30s：3 团灰白飘升的像素魂魄光焰
          if (t < 0.34) {
            var sk = 1 - smooth(0.18, 0.34, t);
            for (var g = -1; g <= 1; g++) {
              var gx = u.x + g * 12 * sK + Math.sin(t * 14 + g) * 4;
              var gy = u.y - t * 95 * sK + Math.abs(g) * 6 * sK;
              p.circle(gx, gy, 4.5 * sK * sk, C[2], sk * 0.85);
              p.disc(gx, gy - 1, 2.2 * sK * sk, WHITE, sk);
              p.line(gx, gy + 3 * sK, gx - g * 3, gy + 12 * sK, C[1], sk * 0.7);
            }
          }
          // 0.24~0.58s：金碧重生圣柱与华光复苏！
          if (t > 0.24) {
            var age = t - 0.24, rk = 1 - age / 0.34;
            p.beam(u.x, u.footY, u.x, u.footY - 68 * sK * ease.outCubic(Math.min(1, age * 5)), 9 * rk * sK, function (uu, vv) { return vv < 0.45 ? WHITE : (vv < 0.75 ? C[4] : C[3]); }, rk * 0.9);
            if (age < 0.14) flare(p, u.x, u.y, 32 * sK * (1 - age / 0.14), 1 - age / 0.14, H);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 15. 正式通用普攻分发器（feedback.attack：6 式随机招式 × 5 态各 3 种随机结算特效）
  // =========================================================================
  var ATTACK_VARIANT_MAP = {
    'slash-down': 0,
    'slash-up': 1,
    thrust: 2,
    sweep: 3,
    cross: 4,
    'crescent-wave': 5,
  };

  FX.register({
    id: 'feedback.attack',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·通用六式普攻与五态结算',
    subtitle: '正式战斗通用普攻 · 6 式随机刀锋 + 命中/未命中/破招/化解/暴击 15 态随机',
    element: 'none',
    elementLabel: '通用普攻',
    targetMode: 'single',
    glyph: '攻',
    accent: '#fde047',
    duration: 0.52,
    create: function (env) {
      var ex = env.extra || {};
      var v = ex.attackVariant;
      var idx = typeof v === 'string' && ATTACK_VARIANT_MAP[v] !== undefined
        ? ATTACK_VARIANT_MAP[v]
        : (typeof v === 'number' ? Math.abs(v | 0) : Math.abs(env.seed | 0)) % BASICS.length;
      var spec = BASICS[idx] || BASICS[0];
      return createBasicAttackInstance(env, spec, {
        hit: ex.hit !== false,
        crit: !!ex.crit,
        broken: !!ex.broken,
        parried: !!ex.parried,
        resultVariant: ex.resultVariant,
      });
    },
  });

  // =========================================================================
  // 16. 主动技能破招 / 被化解 / 普通受击随机激荡反馈（feedback.impact）
  // =========================================================================
  FX.register({
    id: 'feedback.impact',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·破招拆招受击随机激荡',
    subtitle: '通用打击反馈 · 破招碎甲裂星 / 被化解御盾太极 / 受击火花各 3 式随机',
    element: 'none',
    elementLabel: '受击反馈',
    targetMode: 'single',
    glyph: '震',
    accent: '#f97316',
    duration: 0.5,
    create: function (env) {
      var ex = env.extra || {};
      var kind = ex.broken ? 'break' : (ex.parried ? 'parry' : 'hit');
      return createOutcomeFeedback(kind, env, ex.resultVariant, 0);
    },
  });

  // =========================================================================
  // 17. 地面五行聚灵蓄力吟唱法阵（feedback.castRing · 常驻持久态 + pulse 释放收束）
  // =========================================================================
  var ELEMENT_RING_PALS = {
    metal: ['#451a03', '#d97706', '#facc15', '#fef08a', '#ffffff'],
    wood: ['#052e16', '#16a34a', '#4ade80', '#bbf7d0', '#ffffff'],
    water: ['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'],
    fire: ['#450a0a', '#ea580c', '#fb923c', '#fed7aa', '#ffffff'],
    earth: ['#451a03', '#a16207', '#eab308', '#fef08a', '#ffffff'],
    none: ['#1e1b4b', '#6366f1', '#a5b4fc', '#e0e7ff', '#ffffff'],
  };

  FX.register({
    id: 'feedback.castRing',
    category: 'feedback',
    hiddenInGallery: true,
    isPersistentOnly: true,
    name: '反馈·五行吟唱聚灵阵',
    subtitle: '蓄力读条地面法阵 · 随五行切色旋转汇聚灵点',
    element: 'none',
    elementLabel: '吟唱蓄力',
    targetMode: 'self',
    glyph: '吟',
    accent: '#a5b4fc',
    duration: 0.5,
    create: function (env) {
      var inst = FX.byId['feedback.castRing'].createPersistent(env);
      var anc = env.primaryTarget || env.origin;
      var t = 0;
      return {
        duration: 0.5,
        update: function (dt) { t += dt; if (inst.update) inst.update(dt); },
        drawBack: function (p) { inst.drawBack(p, t, anc); },
        draw: function (p) { inst.draw(p, t, anc); },
      };
    },
    createPersistent: function (env) {
      var ex = env.extra || {};
      var elKey = ex.element && ELEMENT_RING_PALS[ex.element] ? ex.element : 'none';
      var C = fit(ELEMENT_RING_PALS[elKey], 5);
      var R = new Rng(env.seed);
      var castSec = Math.max(0.25, ((ex.castMs || 1200) / 1000));
      var pulseEnergy = 0;
      var sparks = [];
      for (var i = 0; i < 10; i++) {
        sparks.push({ ang: (i / 10) * TAU, rFrac: R.range(0.55, 1.05), ph: R.range(0, TAU), spd: R.range(1.6, 2.8) });
      }
      return {
        pulse: function () { pulseEnergy = 1; },
        countParticles: function () { return sparks.length; },
        update: function (dt) {
          if (pulseEnergy > 0) pulseEnergy = Math.max(0, pulseEnergy - dt * 4.5);
        },
        drawBack: function (p, t, anc) {
          var prog = clamp(t / castSec);
          var rx = Math.max(18, (anc.w || 32) * 0.72) * (0.86 + 0.14 * prog + pulseEnergy * 0.25);
          var ry = rx * 0.34;
          var fy = anc.footY - 2;
          var a = 0.65 + 0.25 * prog;
          // 地面旋转八卦灵纹阵环
          FX.drawBaguaArray(p, anc.x, fy, rx, ry, t * (2.2 + prog * 1.8), C[2], pulseEnergy > 0.2 ? WHITE : C[3], a, 6);
          band(p, anc.x, fy, rx * (1 - 0.14 * Math.sin(t * 6)), 0.34, 1.8 + pulseEnergy * 1.6, a, [C[1], C[2], C[3], WHITE], null, pulseEnergy > 0.35);
          p.glow(anc.x, fy, rx * 1.1, C[2], 0.28 + pulseEnergy * 0.45);
        },
        draw: function (p, t, anc) {
          var prog = clamp(t / castSec);
          var rx = Math.max(16, (anc.w || 32) * 0.66);
          for (var i = 0; i < sparks.length; i++) {
            var sp = sparks[i];
            var u = (t * sp.spd + sp.ph) % 1;
            var ang = sp.ang + t * 2.6;
            var curR = rx * sp.rFrac * (1 - u * 0.55);
            var px = anc.x + Math.cos(ang) * curR;
            var py = anc.footY - 3 - u * ((anc.h || 46) * 0.78);
            p.dot(px, py, u > 0.65 ? WHITE : C[3], (1 - u * 0.6) * (0.65 + 0.35 * prog));
          }
          if (pulseEnergy > 0.08) {
            p.ring(anc.x, anc.y, (10 + 22 * (1 - pulseEnergy)), 2.5 * pulseEnergy, WHITE, pulseEnergy);
          }
        },
      };
    },
  });

  // =========================================================================
  // 18. 战内倒地复活金莲圣柱（feedback.revive）
  // =========================================================================
  FX.register({
    id: 'feedback.revive',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·金莲复苏',
    subtitle: '战内复活 · 八瓣金碧仙莲与冲天复苏圣柱',
    element: 'wood',
    elementLabel: '复苏重生',
    targetMode: 'singleAlly',
    glyph: '复',
    accent: '#4ade80',
    duration: 0.56,
    create: function (env) {
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), u = env.primaryTarget || env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, H[3], H[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.02) {
            sent = true;
            for (var i = 0; i < 56; i++) {
              ps.spawn(P.STAR, u.x + R.range(-18, 18) * sK, u.footY - R.range(0, 12), R.range(-24, 24), -R.range(70, 195) * sK, R.range(0.24, 0.48), R.pick([WHITE, H[3], H[2]]), R.range(1.0, 2.2));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.56, t);
          drawPixelLotus(p, u.x, u.footY - 2, 26 * sK, 9.5 * sK, 8, t * 2.4, H, fk, ease.outBack(clamp(t / 0.16)));
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.28, 0.56, t), hCur = 72 * sK * ease.outCubic(clamp(t / 0.18));
          p.beam(u.x, u.footY, u.x, u.footY - hCur, 10 * fk * sK, function (uu, vv) { return vv < 0.42 ? WHITE : vv < 0.72 ? H[3] : H[2]; }, fk * 0.92);
          if (t < 0.2) flare(p, u.x, u.y, 34 * sK * (1 - t / 0.2), 1 - t / 0.2, H);
          p.glow(u.x, u.y, 34 * sK, H[2], 0.48 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 19. 持续回春/回灵微光（feedback.regen）与未知技能兜底爆发（feedback.burst）
  // =========================================================================
  FX.register({
    id: 'feedback.regen',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·回春灵光',
    subtitle: '持续回血/回灵 · 碧翠像素星芒轻升',
    element: 'wood',
    elementLabel: '回春反馈',
    targetMode: 'self',
    glyph: '润',
    accent: '#4ade80',
    duration: 0.46,
    create: function (env) {
      var H = fit(['#052e16', '#22c55e', '#86efac', '#ffffff'], 4);
      var R = new Rng(env.seed), u = env.primaryTarget || env.origin, sK = env.isPortrait ? 0.86 : 1.04;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, H[2], H[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.46,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent) {
            sent = true;
            for (var i = 0; i < 28; i++) {
              ps.spawn(P.STAR, u.x + R.range(-15, 15) * sK, u.footY - R.range(2, 26), R.range(-16, 16), -R.range(45, 115) * sK, R.range(0.2, 0.42), R.pick([WHITE, H[2], H[1]]), R.range(0.8, 1.7));
            }
          }
          ps.update(dt);
        },
        draw: function (p) {
          var fk = 1 - smooth(0.22, 0.46, t);
          band(p, u.x, u.footY - 2, (12 + 12 * clamp(t / 0.38)) * sK, 0.28, 2.2 * fk, fk * 0.8, H);
          p.glow(u.x, u.y, 22 * sK, H[2], 0.34 * fk);
          ps.draw(p, 'front');
        },
      };
    },
  });

  FX.register({
    id: 'feedback.burst',
    category: 'feedback',
    hiddenInGallery: true,
    name: '反馈·通用灵气爆发',
    subtitle: '通用兜底 · 五星灵光激流直击',
    element: 'none',
    elementLabel: '通用爆发',
    targetMode: 'single',
    glyph: '爆',
    accent: '#c084fc',
    duration: 0.5,
    create: function (env) {
      var ex = env.extra || {};
      var elKey = ex.element && ELEMENT_RING_PALS[ex.element] ? ex.element : 'none';
      var C = fit(ELEMENT_RING_PALS[elKey], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget || o, sK = env.isPortrait ? 0.86 : 1.06;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, burst = false;
      return {
        duration: 0.5,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!burst && t >= 0.08) {
            burst = true;
            for (var i = 0; i < 46; i++) {
              var a = R.range(0, TAU), sp = R.range(90, 290) * sK;
              ps.spawn(i % 2 ? P.STAR : P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 30, R.range(0.16, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 1.9));
            }
          }
          ps.update(dt);
        },
        draw: function (p) {
          if (t < 0.2) {
            var q = ease.outQuad(clamp(t / 0.1)), af = 1 - smooth(0.1, 0.2, t);
            var px = o.frontX + (u.x - o.frontX) * q, py = o.y + (u.y - o.y) * q;
            p.beam(o.frontX, o.y, px, py, 5 * af * sK, function (uu, vv) { return vv < 0.4 ? WHITE : C[2]; }, af);
          }
          if (t >= 0.08) {
            var age = t - 0.08, fk = 1 - clamp(age / 0.42);
            p.ring(u.x, u.y, (8 + 32 * ease.outCubic(clamp(age / 0.35))) * sK, 3.6 * fk, age < 0.08 ? WHITE : C[3], fk);
            if (age < 0.16) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.16), 1 - age / 0.16, C);
            p.glow(u.x, u.y, 28 * sK, C[2], 0.44 * fk);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });
})(window);
