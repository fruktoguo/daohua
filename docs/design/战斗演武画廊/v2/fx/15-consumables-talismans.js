/**
 * 15 · 战斗符箓全集（S 级像素体渲染重铸版 · 全部 9 种战斗符箓 · 全员 <= 0.60s）
 * 严格对照 config/game-data/items/materials.json 与 actions/talismans.json 真实机制与文案逐符定制：
 * 雷击符 · 神行符 · 定神符 · 血剑符 · 怒焰符 · 隐身符 · 惊涛符 · 玄盾符 · 破罡符
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, Bits = FX.Bits, P = FX.P, PF = FX.PF, B = FX.B, Rng = FX.Rng;
  var WaterDrops = FX.WaterDrops, WaterRipples = FX.WaterRipples;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, crackleBolt = FX.crackleBolt, scorchFloor = FX.scorchFloor;
  var drawTalismanPaper = FX.drawTalismanPaper, drawBaguaArray = FX.drawBaguaArray;
  var drawFlame = FX.drawFlame, drawPixelSword = FX.drawPixelSword, drawPixelChain = FX.drawPixelChain;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE, hex = FX.hex;

  // =========================================================================
  // 符箓专属 S 级像素体渲染原语
  // =========================================================================

  /** 像素实体「双足青风羽翼」（用于神行符） */
  function drawWindWing(p, bx, by, dir, span, flap, pal, alpha) {
    if (alpha <= 0.02) return;
    for (var f = 0; f < 3; f++) {
      var u = f / 2;
      var ang = -0.25 - u * 0.42 + flap * 0.14;
      var len = span * (1.0 - u * 0.22);
      var ex = bx + dir * Math.cos(ang) * len, ey = by + Math.sin(ang) * len;
      var mx = bx + dir * Math.cos(ang - 0.18) * len * 0.56, my = by + Math.sin(ang - 0.18) * len * 0.56;
      var nx = bx + dir * Math.cos(ang + 0.14) * len * 0.45, ny = by + Math.sin(ang + 0.14) * len * 0.45;
      p.poly([[bx, by], [mx, my], [ex, ey], [nx, ny]], f === 0 ? pal[2] : pal[1], alpha * (0.95 - u * 0.12));
      p.line(bx, by, ex, ey, WHITE, alpha * 0.85);
    }
  }

  /** 像素实体「古韵鸢形玄青铁盾」（用于玄盾符） */
  function drawKiteShield(p, cx, cy, w, h, pal, alpha) {
    if (alpha <= 0.02) return;
    var hw = w * 0.5, hh = h * 0.5;
    p.poly([
      [cx, cy - hh],
      [cx + hw, cy - hh * 0.55],
      [cx + hw * 0.84, cy + hh * 0.3],
      [cx, cy + hh],
      [cx - hw * 0.84, cy + hh * 0.3],
      [cx - hw, cy - hh * 0.55],
    ], pal[1], alpha * 0.88);
    // 盾面亮暗分半与鎏金外框
    p.poly([
      [cx, cy - hh],
      [cx + hw, cy - hh * 0.55],
      [cx + hw * 0.84, cy + hh * 0.3],
      [cx, cy + hh],
    ], pal[2], alpha * 0.65);
    p.line(cx, cy - hh, cx + hw, cy - hh * 0.55, pal[3], alpha);
    p.line(cx + hw, cy - hh * 0.55, cx + hw * 0.84, cy + hh * 0.3, pal[3], alpha);
    p.line(cx + hw * 0.84, cy + hh * 0.3, cx, cy + hh, WHITE, alpha);
    p.line(cx, cy + hh, cx - hw * 0.84, cy + hh * 0.3, pal[3], alpha);
    p.line(cx - hw * 0.84, cy + hh * 0.3, cx - hw, cy - hh * 0.55, pal[3], alpha);
    p.line(cx - hw, cy - hh * 0.55, cx, cy - hh, WHITE, alpha);
    // 脊棱与护心宝珠
    p.line(cx, cy - hh * 0.82, cx, cy + hh * 0.82, WHITE, alpha * 0.85);
    p.line(cx - hw * 0.7, cy - hh * 0.15, cx + hw * 0.7, cy - hh * 0.15, pal[3], alpha * 0.85);
    p.disc(cx, cy - hh * 0.15, Math.max(2, w * 0.13), WHITE, alpha);
  }

  /** 像素实体「多边形旋转碎盾片」（用于破罡符） */
  function drawArmorShard(p, x, y, s, a, c1, c2, alpha) {
    var ca = Math.cos(a), sa = Math.sin(a);
    p.poly([
      [x + ca * s, y + sa * s],
      [x - sa * s * 0.75, y + ca * s * 0.75],
      [x - ca * s * 0.9, y - sa * s * 0.9],
      [x + sa * s * 0.5, y - ca * s * 0.5],
    ], c1, alpha);
    p.line(x + ca * s, y + sa * s, x - sa * s * 0.75, y + ca * s * 0.75, c2, alpha);
  }

  // =========================================================================
  // 1. 雷击符（朱笔走雷纹祭出召天霆 · 朱砂飞符自燃化雷阵 + 双叉银青天霆）
  // =========================================================================
  FX.register({
    id: 'item.leiji-talisman',
    category: 'talisman',
    name: '雷击符',
    subtitle: '一阶攻击符 · 朱砂雷符自燃召天霆',
    element: 'wood',
    elementLabel: '雷击灵符',
    targetMode: 'single',
    glyph: '雷',
    accent: '#5be4a8',
    tags: ['朱砂飞符弧线悬顶', '符燃化雷印', '分叉银青木雷柱'],
    desc: '朱笔走雷纹，祭出召天霆：黄纸朱砂符沿火弧飞抵主目标上空自燃成雷印，劈落双叉银青天霆木雷与焦地雷环！',
    duration: 0.56,
    create: function (env) {
      var C = fit(FX.PAL.lightning, 7), R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var topY = Math.max(8, u.headY - 56 * sK);
      var bMain = zigzag(R, u.x, topY, u.x, u.footY, 0.2, 0.36);
      var bLeft = zigzag(R, u.x - 2, topY + 12, u.x - 16 * sK, u.footY - 4, 0.3, 0.44);
      var bRight = zigzag(R, u.x + 2, topY + 10, u.x + 15 * sK, u.footY - 2, 0.3, 0.44);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[5], C[4], C[3]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.03, shake: 0.18, amp: 4.8, targetIds: [u.id], skin: 'lightning', damage: Math.round(320 + R.range(-18, 30)), badge: '雷击符·天霆' });
            lights.add(u.x, u.y, 72 * sK, C[4], 0.92, 0.26);
            for (var i = 0; i < 68; i++) {
              var a = R.range(0, TAU), sp = R.range(100, 350) * sK;
              ps.spawn(P.SPARK, u.x + R.range(-6, 6), u.y + R.range(-8, 8), Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.14, 0.34));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.12) {
            var age = t - 0.12, fk = 1 - clamp(age / 0.42);
            drawBaguaArray(p, u.x, topY + 4, 18 * sK, 5.5 * sK, t * 7, C[4], WHITE, fk * 0.9, 6);
            scorchFloor(p, u.x, u.footY, 32 * sK, fk, fk, 5);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 飞符沿弧线飞至顶空 + 尾迹符火
          if (t < 0.21) {
            var q = ease.outQuad(clamp(t / 0.13)), af = t > 0.14 ? 1 - (t - 0.14) / 0.07 : 1;
            var fx = o.frontX + (u.x - o.frontX) * q;
            var fy = o.y + (topY - o.y) * q - Math.sin(q * Math.PI) * 16 * sK;
            p.line(o.frontX + (u.x - o.frontX) * Math.max(0, q - 0.22), o.y + (topY - o.y) * Math.max(0, q - 0.22) - Math.sin(Math.max(0, q - 0.22) * Math.PI) * 16 * sK, fx, fy, hex('#facc15'), af * 0.78);
            drawTalismanPaper(p, fx, fy, 9.5 * sK, 16 * sK, t * 14, hex('#f3d27a'), hex('#92400e'), hex('#dc2626'), C[4], af);
          }
          if (t >= 0.14 && t < 0.52) {
            var age = t - 0.14, fk = 1 - age / 0.38;
            if (age < 0.13) p.beam(u.x, topY, u.x, u.footY, (12 * (1 - age / 0.13) + 1.5) * sK, function (uu, vv) { return vv < 0.48 ? WHITE : C[4]; }, 1 - age / 0.13);
            strokeBolt(p, bMain, 3.6 * fk * sK, C, fk);
            crackleBolt(p, bLeft, fk * 0.85, C, 0.36);
            crackleBolt(p, bRight, fk * 0.85, C, 0.36);
            band(p, u.x, u.footY, (8 + 36 * ease.outCubic(age / 0.38)) * sK, 0.22, 4.4 * fk, fk, C, null, age < 0.06);
            if (age < 0.14) flare(p, u.x, u.y, 30 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 2. 神行符（符贴双足起清风 · 双足青符展实体御风双翼 + 疾风残像）
  // =========================================================================
  FX.register({
    id: 'item.shenxing-talisman',
    category: 'talisman',
    buffLabel: '神行',
    name: '神行符',
    subtitle: '一阶身法符 · 双足青符展御风羽翼',
    element: 'wood',
    elementLabel: '清风神行',
    targetMode: 'self',
    glyph: '行',
    accent: '#34d399',
    tags: ['双足贴青灵符', '实体青白御风双翼', '双态疾风羽翼常驻'],
    desc: '符贴双足起清风：两张御风灵符贴合双足，骤然舒展实体青白羽片御风双翼并卷起上升流风漩涡！',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#052e16', '#10b981', '#6ee7b7', '#ffffff'], 4), R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[2], C[1]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'heal', badge: '神行 · 行速+10%' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), sp = R.range(90, 260) * sK;
              ps.spawn(P.STREAK, o.x + R.range(-12, 12), o.footY - R.range(2, 26), Math.cos(a) * sp, -R.range(25, 110), R.range(0.16, 0.36), R.pick([WHITE, C[2], C[1]]));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var u = clamp(t / 0.48), fk = 1 - u;
          band(p, o.x, o.footY, (10 + 34 * ease.outCubic(u)) * sK, 0.22, 4.0 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
          ps.draw(p, 'back');
        },
        draw: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          if (t < 0.24) {
            var k = 1 - smooth(0.14, 0.24, t);
            drawTalismanPaper(p, o.x - 11 * sK, o.footY - 7 * sK, 7 * sK, 12 * sK, -0.32, hex('#a7f3d0'), hex('#047857'), hex('#064e3b'), C[2], k);
            drawTalismanPaper(p, o.x + 11 * sK, o.footY - 7 * sK, 7 * sK, 12 * sK, 0.32, hex('#a7f3d0'), hex('#047857'), hex('#064e3b'), C[2], k);
          }
          // 双足骤展实体青白御风双翼！
          if (t >= 0.05) {
            var sp = ease.outBack(clamp((t - 0.05) / 0.14));
            var flap = Math.sin(t * 28);
            drawWindWing(p, o.x - 8 * sK, o.footY - 9 * sK, -1, 26 * sK * sp, flap, C, fk);
            drawWindWing(p, o.x + 8 * sK, o.footY - 9 * sK, 1, 26 * sK * sp, flap, C, fk);
          }
          // 旋风气流丝带绕身扶摇直上
          for (var s = 0; s < 2; s++) {
            var prev = null;
            for (var k2 = 0; k2 <= 12; k2++) {
              var v = k2 / 12, a = t * 18 + s * Math.PI + v * TAU * 1.3;
              var px = o.x + Math.cos(a) * (20 * (1 - v * 0.3)) * sK, py = o.footY - v * 48 * sK;
              if (prev) p.beam(prev[0], prev[1], px, py, (2.2 - v) * fk * sK, s === 0 ? WHITE : C[2], fk * 0.9);
              prev = [px, py];
            }
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#052e16', '#10b981', '#6ee7b7', '#ffffff'], 4);
      return {
        countParticles: function () { return 6; },
        drawBack: function (p, t, anc) { band(p, anc.x, anc.footY, anc.w * 0.62, 0.22, 1.8, 0.68, C, function (g) { return Math.sin(g) < 0; }); },
        draw: function (p, t, anc) {
          var flap = Math.sin(t * 9);
          drawWindWing(p, anc.x - anc.w * 0.35, anc.footY - 6, -1, 14, flap, C, 0.88);
          drawWindWing(p, anc.x + anc.w * 0.35, anc.footY - 6, 1, 14, flap, C, 0.88);
        },
      };
    },
  });

  // =========================================================================
  // 3. 定神符（黄纸敕令锁神魂 · 巨大镇魂黄符贴面 + 4 条逐节像素金链绷锁 + 麻痹电花）
  // =========================================================================
  FX.register({
    id: 'item.dingshen-talisman',
    category: 'talisman',
    name: '定神符',
    subtitle: '一阶控制符 · 巨大镇魂黄符金链锁身',
    element: 'none',
    elementLabel: '镇魂金符',
    targetMode: 'single',
    glyph: '定',
    accent: '#facc15',
    tags: ['巨大镇魂朱砂黄符', '四条逐节像素锁魂链', '施加5层麻痹'],
    desc: '黄纸敕令锁神魂：巨大镇魂黄符疾飞拍额镇压，四条逐节实体黄金锁链自虚空绷紧缠锁目标，施加 5 层麻痹！',
    duration: 0.56,
    create: function (env) {
      var G = fit(['#422006', '#a16207', '#eab308', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[3], G[2]] });
      var bolt = zigzag(R, u.x - 16 * sK, u.y - 10 * sK, u.x + 16 * sK, u.y + 10 * sK, 0.32, 0.42);
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.03, shake: 0.14, amp: 3.4, targetIds: [u.id], skin: 'gold', badge: '定神锁魂 · 麻痹×5' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), sp = R.range(75, 230) * sK;
              ps.spawn(P.STAR, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.16, 0.36), R.pick([WHITE, G[3], G[2]]), R.range(0.9, 2.1));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.14) {
            var fk = 1 - (t - 0.14) / 0.42;
            drawBaguaArray(p, u.x, u.footY, 26 * sK, 7 * sK, t * 4, G[2], WHITE, fk, 8);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 飞符拍额定神 + 四条逐节实体锁魂金链交叉扣锁！
          if (t >= 0.14) {
            var age = t - 0.14, fk = 1 - age / 0.42, lock = ease.outBack(clamp(age / 0.12));
            var d = (32 - 6 * lock) * sK;
            drawPixelChain(p, u.x - d, u.y - d * 0.72, u.x + d, u.y + d * 0.72, 3 * sK, G, fk, 5.0 * sK);
            drawPixelChain(p, u.x + d, u.y - d * 0.72, u.x - d, u.y + d * 0.72, -3 * sK, G, fk, 5.0 * sK);
            drawPixelChain(p, u.x - d * 0.9, u.y + 4 * sK, u.x + d * 0.9, u.y + 4 * sK, 5 * sK, G, fk * 0.9, 4.8 * sK);
            crackleBolt(p, bolt, fk * 0.85, G, 0.38);
            p.ring(u.x, u.y, (30 - 12 * lock) * sK, 2.2 * fk, WHITE, fk);
          }
          if (t < 0.48) {
            var q = ease.outExpo(clamp(t / 0.14)), fk2 = t > 0.28 ? 1 - (t - 0.28) / 0.2 : 1;
            var fx = o.frontX + (u.x - o.frontX) * q, fy = o.y + (u.y - 6 * sK - o.y) * q;
            drawTalismanPaper(p, fx, fy, 12.5 * sK, 21 * sK, (1 - q) * 3.8, hex('#fde047'), hex('#92400e'), hex('#b91c1c'), G[2], fk2);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // =========================================================================
  // 4. 血剑符（饮血为引符出剑鸣 · 血气灌符化实体血金巨剑 + 血焰尾迹贯体！）
  // =========================================================================
  FX.register({
    id: 'item.jian-talisman',
    category: 'talisman',
    name: '血剑符',
    subtitle: '一阶血煞符 · 饮血化实体血金巨剑',
    element: 'metal',
    elementLabel: '血剑灵符',
    targetMode: 'single',
    glyph: '剑',
    accent: '#ef4444',
    tags: ['精血灌符自燃', '实体血槽剑格巨剑', '贯体血焰斩爆'],
    desc: '饮血为引，符出剑鸣：消耗 5% 气血点燃赤金血符，化作一柄燃烧血焰的实体庚金血巨剑雷霆洞穿主目标！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#280408', '#991b1b', '#ef4444', '#fca5a5', '#fde047', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, dir = env.dir, sK = env.isPortrait ? 0.88 : 1.12;
      var ang = Math.atan2(u.y - o.y, u.x - o.frontX);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[4], C[2], C[1]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ casterAction: 'attack', casterId: o.id, stop: 0.038, shake: 0.24, amp: 5.6, targetIds: [u.id], skin: 'burn', damage: Math.round(540 + R.range(-25, 45)), crit: true, badge: '血剑符·贯体' });
            lights.add(u.x, u.y, 82 * sK, C[2], 0.95, 0.28);
            for (var i = 0; i < 80; i++) {
              var a = ang + R.range(-1.2, 1.2), sp = R.range(130, 420) * sK;
              ps.spawn(i % 4 === 0 ? P.STREAK : P.SPARK, u.x, u.y + R.range(-8, 8), Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.16, 0.36), R.pick([WHITE, C[4], C[2], C[1]]));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.14) drawFlame(p, o.frontX + dir * 10 * sK, o.y + 8 * sK, 6 * sK, 16 * sK, C, t * 24, 1 - t / 0.14, 1);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 0~0.14s：血符在身前燃烧吸取血气
          if (t < 0.14) {
            drawTalismanPaper(p, o.frontX + dir * 10 * sK, o.y, 9.5 * sK, 16 * sK, 0.12, hex('#7f1d1d'), hex('#fde047'), WHITE, C[2], 1 - t / 0.14);
          }
          // 0.08~0.48s：实体血金巨剑（带剑身/剑脊/十字剑格/剑柄 + 血色剑气拖尾）贯穿目标！
          if (t >= 0.08 && t < 0.48) {
            var age = t - 0.08, pr = ease.outExpo(clamp(age / 0.085)), fk = 1 - smooth(0.18, 0.4, age);
            var sx = o.frontX + dir * 6 * sK, ex = u.x + dir * 24 * sK;
            var cx = sx + (ex - sx) * pr, cy = o.y + (u.y - o.y) * pr;
            // 剑气血色拖尾通道
            p.beam(sx, o.y, cx, cy, (7 * fk + 1) * sK, function (uu, vv) { return vv < 0.35 ? C[4] : C[1]; }, fk * 0.78);
            // 实体像素血金巨剑本体！
            drawPixelSword(p, cx, cy, 46 * sK, ang, C, fk, 1.35);
            if (t >= 0.14 && t < 0.34) {
              var hk = 1 - (t - 0.14) / 0.2;
              p.ring(u.x, u.y, (8 + 30 * ease.outCubic(1 - hk)) * sK, 3.6 * hk, C[2], hk);
              flare(p, u.x, u.y, 38 * sK * hk, hk, C);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 5. 怒焰符（赤符焚空降火云 · 全敌阵翻滚火海云团 + 满屏火球陨雨 + 全敌燃烧真火舌）
  // =========================================================================
  FX.register({
    id: 'item.nuyan-talisman',
    category: 'talisman',
    name: '怒焰符',
    subtitle: '二阶火符 · 翻滚火云全阵陨火燃烧',
    element: 'fire',
    elementLabel: '怒焰火符',
    targetMode: 'allEnemies',
    glyph: '焰',
    accent: '#f97316',
    tags: ['赤炎飞符焚空', '全阵翻滚火海云团', '全敌陨火与真火舌'],
    desc: '赤符焚空降火云：赤红灵符冲霄自燃，铺开覆盖整片敌阵的暗红翻滚火云，倾泻火球雨并在每个敌人脚下燃起连绵燃烧真火舌！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var cloudY = Math.max(10, tb.headY - 18 * sK);
      // 为每个敌人都生成 2~3 颗从头顶降落的实体拖尾火球
      var meteors = [];
      for (var m = 0; m < allT.length; m++) {
        var tu = allT[m], cnt = tu.id === primary.id ? 3 : 2;
        for (var j = 0; j < cnt; j++) {
          var ox = R.range(-18, 18) * sK;
          meteors.push({
            u: tu,
            sx: tu.x + ox - 10 * sK,
            sy: Math.max(cloudY + 4, tu.headY - R.range(24, 52) * sK),
            ex: tu.x + ox * 0.45,
            ey: tu.footY - R.range(4, 18),
            t0: 0.1 + j * 0.055 + (m % 2) * 0.025,
            r: (tu.id === primary.id ? 5.2 : 3.8) * sK,
          });
        }
      }
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.16) {
            hit1 = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.032, shake: 0.22, amp: 5.2, targetIds: [primary.id], skin: 'burn', damage: Math.round(340 + R.range(-18, 30)), crit: true, badge: '怒焰焚空·燃烧' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.45, F[3], 0.85, 0.3);
            for (var i = 0; i < 86; i++) {
              var h = allT[i % allT.length];
              ps.spawn(i % 3 === 0 ? P.FIRE : P.SPARK, h.x + R.range(-20, 20) * sK, h.footY - R.range(4, 24), R.range(-55, 55), -R.range(45, 160) * sK, R.range(0.18, 0.38), 0, R.range(2.6, 5.2) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(220 + R.range(-15, 25)), badge: '怒焰燃烧' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          var ck = smooth(0.06, 0.16, t) * (1 - smooth(0.4, 0.58, t));
          if (ck > 0.02) {
            var span = Math.max(48 * sK, tb.halfW + 30 * sK);
            for (var i = 0; i < 8; i++) {
              var q = (i / 7) * 2 - 1;
              var fx = tb.cx + q * span + Math.sin(t * 7 + i * 2.1) * 4;
              var fy = cloudY + ((i * 5) % 8);
              var cr = (14 + ((i * 7) % 8)) * sK;
              p.disc(fx, fy, cr, i % 2 ? F[0] : F[1], 0.88 * ck);
              p.disc(fx, fy + 4, cr * 0.65, F[2], 0.65 * ck);
            }
          }
          if (t >= 0.16) {
            var age = t - 0.16, fk = 1 - smooth(0.24, 0.42, age);
            for (var k = 0; k < allT.length; k++) {
              var h = allT[k], isP = h.id === primary.id;
              scorchFloor(p, h.x, h.footY, (isP ? 28 : 18) * sK, fk, fk, isP ? 5 : 3);
              drawFlame(p, h.x, h.footY + 2, (isP ? 6.5 : 4.5) * sK, (isP ? 26 : 18) * sK, F, t * 20 + k * 2, fk * 0.95, k + 1);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.17) {
            var q = ease.outQuad(clamp(t / 0.12)), af = t > 0.12 ? 1 - (t - 0.12) / 0.05 : 1;
            drawTalismanPaper(p, o.frontX + (tb.cx - o.frontX) * q, o.y + (cloudY - o.y) * q, 10 * sK, 16 * sK, t * 16, hex('#f97316'), hex('#7c2d12'), WHITE, F[4], af);
          }
          // 实体拖尾陨火球雨精准砸向每一个敌人！
          for (var i = 0; i < meteors.length; i++) {
            var m = meteors[i], mu = (t - m.t0) / 0.14;
            if (mu < 0 || mu > 1.2) continue;
            var pmu = clamp(mu);
            var mx = m.sx + (m.ex - m.sx) * pmu, my = m.sy + (m.ey - m.sy) * ease.inQuad(pmu);
            var tx = m.sx + (m.ex - m.sx) * Math.max(0, pmu - 0.35), ty = m.sy + (m.ey - m.sy) * ease.inQuad(Math.max(0, pmu - 0.35));
            var fk = mu > 1 ? 1 - (mu - 1) / 0.2 : 1;
            p.beam(tx, ty, mx, my, m.r * 1.15 * fk, function (uu, vv) { return vv < 0.45 ? F[6] : F[2]; }, fk);
            p.circle(mx, my, m.r * fk, F[3], fk);
            p.disc(mx, my, m.r * 0.55 * fk, WHITE, fk);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 6. 隐身符（敛息匿影遁虚空 · 玄墨符燃水墨烟幕 + 虚空遁影星环 + 虚化常驻）
  // =========================================================================
  FX.register({
    id: 'item.yinshen-talisman',
    category: 'talisman',
    buffLabel: '隐身',
    isStealth: true,
    name: '隐身符',
    subtitle: '二阶遁空符 · 玄墨烟幕虚影匿形',
    element: 'none',
    elementLabel: '匿影灵符',
    targetMode: 'self',
    glyph: '隐',
    accent: '#94a3b8',
    tags: ['玄墨银纹灵符', '翻卷水墨烟云幕', '虚空隐身双态常驻'],
    desc: '敛息匿影遁虚空：玄墨银纹灵符旋转自燃，爆开翻滚水墨轻烟与双层虚空遁影涟漪，彻底消弭自身威胁！',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#020617', '#1e293b', '#475569', '#94a3b8', '#e0f2fe', '#ffffff'], 6);
      var R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[4], C[3]] });
      var t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'void', badge: '隐身 · 威胁-100%' });
            for (var i = 0; i < 28; i++) {
              ps.spawn(P.SMOKE, o.x + R.range(-16, 16) * sK, o.y + R.range(-18, 18), R.range(-65, 65), -R.range(18, 62), R.range(0.24, 0.44), i % 2 ? C[1] : C[2], R.range(4.5, 8.2) * sK, 0, PF.BIG);
            }
            for (var s = 0; s < 38; s++) {
              ps.spawn(P.STAR, o.x + R.range(-20, 20) * sK, o.y + R.range(-22, 22), R.range(-35, 35), -R.range(18, 60), R.range(0.18, 0.38), R.pick([WHITE, C[4], C[3]]), R.range(0.8, 1.9));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.32, 0.54, t);
          // 翻卷玄墨水墨云团
          for (var i = 0; i < 5; i++) {
            var a = t * 4 + (i * TAU) / 5, rr = (10 + 14 * ease.outCubic(clamp(t / 0.25))) * sK;
            p.disc(o.x + Math.cos(a) * rr, o.y + Math.sin(a) * rr * 0.7, (11 - i) * sK, i % 2 ? C[0] : C[1], fk * 0.72);
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.24) drawTalismanPaper(p, o.x, o.y, 10.5 * sK, 17 * sK, t * 11, hex('#1e293b'), hex('#cbd5e1'), WHITE, C[3], 1 - t / 0.24);
          var fk = 1 - clamp(t / 0.5);
          // 虚空遁影双层波纹 + 横向隐身扫描线
          p.ring(o.x, o.y, (10 + 34 * ease.outCubic(clamp(t / 0.36))) * sK, 2.4 * fk, C[4], fk);
          p.ring(o.x, o.y, (6 + 22 * ease.outCubic(clamp(t / 0.36))) * sK, 1.5 * fk, WHITE, fk * 0.85);
          for (var y = -16; y <= 16; y += 6) {
            var w = (18 - Math.abs(y) * 0.6) * sK * fk;
            p.line(o.x - w, o.y + y * sK, o.x + w, o.y + y * sK, C[4], fk * 0.65);
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#334155', '#94a3b8', '#e2e8f0'], 3);
      return {
        countParticles: function () { return 4; },
        draw: function (p, t, anc) {
          for (var i = 0; i < 3; i++) {
            var a = t * 2.4 + (i * TAU) / 3;
            var x = anc.x + Math.cos(a) * anc.w * 0.55, y = anc.y + Math.sin(a) * anc.h * 0.38;
            p.circle(x, y, 1.6, C[2], 0.58);
            p.line(x - 5, y, x + 5, y, C[1], 0.42);
          }
        },
      };
    },
  });

  // =========================================================================
  // 7. 惊涛符（符起沧澜翻雪浪 · 实体立面雪冠惊涛巨浪墙横扫全敌阵 + 物理水花涟漪）
  // =========================================================================
  FX.register({
    id: 'item.jingtao-talisman',
    category: 'talisman',
    name: '惊涛符',
    subtitle: '三阶水符 · 立面雪冠惊涛拍全阵',
    element: 'water',
    elementLabel: '惊涛灵符',
    targetMode: 'allEnemies',
    glyph: '涛',
    accent: '#38bdf8',
    tags: ['沧澜飞符化海', '实体卷曲雪冠巨浪墙', '物理水花与全敌水柱'],
    desc: '符起沧澜翻雪浪：碧蓝水符炸成滔天沧海，掀起一堵带雪白卷曲浪冠的立面惊涛巨墙排山倒海拍碎全敌阵！',
    duration: 0.58,
    create: function (env) {
      var C = fit(FX.PAL.water, 8), R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, dir = env.dir, sK = env.isPortrait ? 0.86 : 1.08;
      var drops = new WaterDrops({ sy: 0.24, g: 520, onLand: function (d) { rings.add(d.x, d.z, 1, 12 * sK, 0.24, { n: 2, k: 0.9, hot: 0.05 }); } });
      var rings = new WaterRipples({ sy: 0.24 });
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[6], C[5], C[3]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + drops.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.14) {
            hit1 = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.034, shake: 0.24, amp: 5.4, targetIds: [primary.id], skin: 'ice', damage: Math.round(450 + R.range(-20, 35)), crit: true, badge: '惊涛翻浪' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.4, C[5], 0.82, 0.3);
            for (var i = 0; i < 84; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(100, 340) * sK;
              ps.spawn(i % 2 ? P.FLAKE : P.SPARK, h.x + R.range(-12, 12), h.y + R.range(-12, 12), Math.cos(a) * sp, Math.sin(a) * sp - 75, R.range(0.18, 0.38), R.pick([WHITE, C[6], C[5]]), R.range(1.0, 2.2));
              if (i < 28) {
                drops.add({ x: h.x + R.range(-18, 18) * sK, z: h.footY / 0.24, h: R.range(8, 28), vx: dir * R.range(30, 110), vz: R.range(-16, 16), vh: R.range(90, 190), s: R.chance(0.45) ? 2 : 1, life: 0.34 });
              }
            }
          }
          if (!hit2 && secs.length && t >= 0.22) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'ice', damage: Math.round(285 + R.range(-15, 25)), badge: '雪浪波及' });
          }
          drops.update(dt); rings.update(dt); ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.13) {
            var u = clamp((t - 0.13) / 0.42), fk = 1 - u;
            for (var i = 0; i < allT.length; i++) {
              band(p, allT[i].x, allT[i].footY, (10 + 28 * ease.outCubic(u)) * sK, 0.22, 4.0 * fk, fk, C, function (g) { return Math.sin(g) < 0; }, u < 0.22);
            }
          }
          rings.draw(p, C, -1); drops.draw(p, C, 'back'); ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.17) {
            var q = ease.outQuad(clamp(t / 0.13)), af = t > 0.13 ? 1 - (t - 0.13) / 0.04 : 1;
            drawTalismanPaper(p, o.frontX + (tb.cx - o.frontX) * q, o.y + (tb.cy - o.y) * q, 9.5 * sK, 16 * sK, t * 14, hex('#38bdf8'), hex('#0369a1'), WHITE, C[5], af);
          }
          // 实体立面翻卷「雪冠惊涛巨浪墙」（纵跨整片敌阵 headY..footY！）
          if (t >= 0.12) {
            var age = t - 0.12, u = clamp(age / 0.44), fk = 1 - smooth(0.55, 1.0, u);
            var sweep = ease.outCubic(clamp(age / 0.28));
            var startX = dir > 0 ? tb.minX - 24 * sK : tb.maxX + 24 * sK;
            var endX = dir > 0 ? tb.maxX + 22 * sK : tb.minX - 22 * sK;
            var wx = startX + (endX - startX) * sweep;
            var topY = tb.headY - 12 * sK, botY = tb.footY + 6 * sK, waveThick = 24 * sK * (1 - u * 0.45);
            // 构建锯齿浪冠巨浪体多边形
            var pts = [[wx - dir * waveThick, botY], [wx - dir * waveThick * 0.7, topY + 6 * sK]];
            var crests = 6;
            for (var c = 0; c <= crests; c++) {
              var q = c / crests, cy = topY + (botY - topY) * q;
              var jut = (c % 2 === 0 ? 14 : 4) * sK * fk + Math.sin(q * 12 + t * 22) * 3;
              pts.push([wx + dir * jut, cy]);
            }
            p.poly(pts, C[2], fk * 0.86);
            // 中层浅蓝涌流
            var innerPts = [[wx - dir * waveThick * 0.45, botY], [wx - dir * waveThick * 0.3, topY + 8 * sK]];
            for (var c2 = 0; c2 <= crests; c2++) {
              var q2 = c2 / crests, cy2 = topY + (botY - topY) * q2;
              var jut2 = (c2 % 2 === 0 ? 11 : 3) * sK * fk + Math.sin(q2 * 12 + t * 22) * 3;
              innerPts.push([wx + dir * jut2, cy2]);
            }
            p.poly(innerPts, C[4], fk * 0.85);
            // 雪白浪冠飞沫卷沿
            var prev = null;
            for (var c3 = 0; c3 <= crests; c3++) {
              var q3 = c3 / crests, cy3 = topY + (botY - topY) * q3;
              var jut3 = (c3 % 2 === 0 ? 14 : 4) * sK * fk + Math.sin(q3 * 12 + t * 22) * 3;
              var px = wx + dir * jut3;
              if (prev) p.beam(prev[0], prev[1], px, cy3, 3.2 * fk * sK, WHITE, fk);
              if (c3 % 2 === 0) p.disc(px, cy3, 3.5 * sK * fk, WHITE, fk * 0.9);
              prev = [px, cy3];
            }
          }
          rings.draw(p, C, 1); drops.draw(p, C, 'front'); ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // =========================================================================
  // 8. 玄盾符（玄纹凝罡护周身 · 立体古韵鸢形玄青铁盾 + 双层六角晶盾墙）
  // =========================================================================
  FX.register({
    id: 'item.xuandun-talisman',
    category: 'talisman',
    buffLabel: '玄盾',
    name: '玄盾符',
    subtitle: '三阶护盾符 · 鸢形玄青古盾双晶壁',
    element: 'none',
    elementLabel: '玄青护盾',
    targetMode: 'self',
    glyph: '盾',
    accent: '#60a5fa',
    tags: ['玄青敕令飞符', '立体古韵鸢形玄盾', '双层晶壁常驻'],
    desc: '玄纹凝罡护周身：玄青敕符于胸前幻化一面厚重立体鸢形玄青古盾，并展开双层六角玄罡护盾（20% 最大气血）！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#0f172a', '#1e40af', '#3b82f6', '#93c5fd', '#ffffff'], 5), R = new Rng(env.seed), o = env.origin, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return o.footY; }, sparks: [WHITE, C[3], C[2]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.1) {
            sent = true;
            env.hit({ casterAction: 'cast', casterId: o.id, targetIds: [o.id], skin: 'shield', shield: 560, badge: '玄盾符·20%护盾' });
            for (var i = 0; i < 56; i++) {
              var a = R.range(0, TAU), rr = R.range(10, 28) * sK;
              ps.spawn(P.STAR, o.x + Math.cos(a) * rr, o.y + Math.sin(a) * rr, Math.cos(a) * 38, Math.sin(a) * 38 - 18, R.range(0.18, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.1));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          var fk = 1 - smooth(0.34, 0.56, t), r = 28 * sK * ease.outBack(clamp(t / 0.15));
          drawBaguaArray(p, o.x, o.y, r, r, t * 3.2, C[2], C[3], fk * 0.9, 6);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.18) drawTalismanPaper(p, o.x, o.y, 10 * sK, 16 * sK, t * 12, hex('#1e3a8a'), hex('#93c5fd'), WHITE, C[2], 1 - t / 0.18);
          var fk = 1 - smooth(0.34, 0.56, t), sc = ease.outBack(clamp((t - 0.04) / 0.14));
          if (t >= 0.04) {
            // 立体鸢形古盾本体 + 外层逆旋六角晶盾壁
            drawKiteShield(p, o.x, o.y, 26 * sK * sc, 32 * sK * sc, C, fk);
            drawBaguaArray(p, o.x, o.y, 22 * sK * sc, 22 * sK * sc, -t * 4.5, C[3], WHITE, fk * 0.78, 6);
            p.glow(o.x, o.y, 34 * sK, C[2], 0.36 * fk);
          }
          ps.draw(p, 'front');
        },
      };
    },
    createPersistent: function (env) {
      var C = fit(['#0f172a', '#1e40af', '#60a5fa', '#bfdbfe', '#ffffff'], 5);
      return {
        countParticles: function () { return 4; },
        draw: function (p, t, anc) {
          var r = Math.max(anc.w, anc.h) * 0.54;
          drawBaguaArray(p, anc.x, anc.y, r, r * 0.92, t * 1.4, C[2], WHITE, 0.65, 6);
          drawKiteShield(p, anc.x + anc.w * 0.42, anc.y - 2, 11, 14, C, 0.78);
        },
      };
    },
  });

  // =========================================================================
  // 9. 破罡符（敕令裂罡万甲同摧 · 全敌显现虚体金盾随即被墨金符震碎成 36 块多边形碎盾飞片！）
  // =========================================================================
  FX.register({
    id: 'item.pogang-talisman',
    category: 'talisman',
    name: '破罡符',
    subtitle: '三阶破甲符 · 全阵金盾震碎飞片',
    element: 'none',
    elementLabel: '破罡敕令',
    targetMode: 'allEnemies',
    glyph: '破',
    accent: '#f43f5e',
    tags: ['墨金破甲敕符', '敌身金盾当场震碎', '36块多边形碎甲弹飞'],
    desc: '敕令裂罡，万甲同摧：墨金敕符砸入敌阵，全体敌人身前虚体护盾瞬间炸裂成漫天旋转多边形碎盾飞片，双抗与减伤大降！',
    duration: 0.58,
    create: function (env) {
      var C = fit(['#240812', '#9f1239', '#f43f5e', '#fde047', '#ffffff'], 5);
      var SH = fit(['#1e3a8a', '#3b82f6', '#93c5fd', '#fef08a', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.1;
      var maxR = Math.max(46 * sK, Math.hypot(tb.halfW, tb.halfH) + 24 * sK);
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[3], C[2]] });
      var shards = new Bits({ ground: function () { return tb.footY; } });
      var t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length + shards.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.14) {
            hit1 = true;
            env.hit({ casterAction: 'cast', casterId: o.id, stop: 0.034, shake: 0.24, amp: 5.4, targetIds: [primary.id], skin: 'burn', badge: '破罡 · 双抗-25.9%' });
            for (var i = 0; i < 36; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(105, 310) * sK;
              shards.add({ kind: B.CHUNK, x: h.x + R.range(-10, 10), y: h.y + R.range(-12, 12), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 70, g: 1.0, drag: 0.35, bounce: 0.35, life: R.range(0.26, 0.42), a: R.range(0, TAU), va: R.range(-20, 20), s: R.range(2.6, 4.6) * sK });
            }
            for (var j = 0; j < 68; j++) {
              var h2 = allT[j % allT.length], a2 = R.range(0, TAU), sp2 = R.range(110, 350) * sK;
              ps.spawn(P.SPARK, h2.x, h2.y, Math.cos(a2) * sp2, Math.sin(a2) * sp2 - 45, R.range(0.14, 0.34));
            }
          }
          if (!hit2 && secs.length && t >= 0.2) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', badge: '破罡裂甲' });
          }
          shards.update(dt); ps.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          // 0~0.16s：每名敌人身前先显现完整的蓝金罡气盾，随后一瞬间震成左右裂片！
          if (t < 0.22) {
            var split = t > 0.14 ? ease.outCubic((t - 0.14) / 0.08) * 14 * sK : 0;
            var sa = t > 0.14 ? 1 - (t - 0.14) / 0.08 : clamp(t / 0.08);
            for (var k = 0; k < allT.length; k++) {
              var h = allT[k];
              if (split <= 0.1) {
                drawKiteShield(p, h.x, h.y, 20 * sK, 24 * sK, SH, sa * 0.9);
              } else {
                // 裂成左右两半崩开！
                p.poly([[h.x - split, h.y - 11 * sK], [h.x - 10 * sK - split, h.y - 5 * sK], [h.x - 8 * sK - split, h.y + 5 * sK], [h.x - split, h.y + 11 * sK]], SH[2], sa);
                p.poly([[h.x + split, h.y - 11 * sK], [h.x + 10 * sK + split, h.y - 5 * sK], [h.x + 8 * sK + split, h.y + 5 * sK], [h.x + split, h.y + 11 * sK]], SH[2], sa);
              }
            }
          }
          if (t < 0.18) {
            var q = ease.outQuad(clamp(t / 0.14)), af = t > 0.14 ? 1 - (t - 0.14) / 0.04 : 1;
            drawTalismanPaper(p, o.frontX + (tb.cx - o.frontX) * q, o.y + (tb.cy - o.y) * q, 11 * sK, 18 * sK, t * 15, hex('#1f172a'), hex('#f43f5e'), hex('#fde047'), C[2], af);
          }
          if (t >= 0.14) {
            var age = t - 0.14, u = clamp(age / 0.42), fk = 1 - u;
            p.ring(tb.cx, tb.cy, (10 + maxR * ease.outCubic(u)) * sK, 4.8 * fk, u < 0.25 ? WHITE : C[2], fk);
            // 每名敌人身上猩红破罡交叉裂痕
            for (var i = 0; i < allT.length; i++) {
              var th = allT[i], cr = (th.id === primary.id ? 14 : 10) * sK;
              p.beam(th.x - cr, th.y - cr, th.x + cr, th.y + cr, 2.6 * fk * sK, C[2], fk);
              p.beam(th.x + cr, th.y - cr, th.x - cr, th.y + cr, 2.6 * fk * sK, C[3], fk);
            }
            if (age < 0.14) flare(p, tb.cx, tb.cy, 34 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          // 36 块旋转多边形棱角碎盾甲片！
          for (var si = 0; si < shards.list.length; si++) {
            var b = shards.list[si];
            drawArmorShard(p, b.x, b.y, b.s, b.a, si % 2 ? SH[2] : C[3], WHITE, Math.min(1, b.life / 0.16));
          }
          ps.draw(p, 'front');
        },
      };
    },
  });
})(window);
