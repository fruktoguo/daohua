/**
 * 17 · 战内核心 Buff / Debuff 全集（S 级真源校准重铸版 · 共 28 项 · 全员双态：<=0.54s 爆发 + 挂身常驻循环）
 * 逐条严格核对 CombatTraitRules.cs / CombatEquipmentRules.cs / AttackConversionRules.cs / physical & spell_abilities.json：
 *   - 已彻底纠正：初见(正向自身 2s +600% 闪避)、欲速则不达(自身极速+抑伤双刃剑)、双极压制(施法者自身代价)、
 *     天枢(苍梧天枢杖术法叠层+技能增幅)、雷劫(10跳引导态)、生机绽放(直疗蓄能每秒全敌术法爆发)
 *   - 已补全真实战内状态：我要打十个 · 单挑王 · 坚决 · 参天决意 · 擎天 · 惊鸿 · 负岳
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, drawBaguaArray = FX.drawBaguaArray;
  var drawFlame = FX.drawFlame, drawPixelLotus = FX.drawPixelLotus, drawPixelSword = FX.drawPixelSword, drawPixelChain = FX.drawPixelChain;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  // =========================================================================
  // Buff 专属实体像素原语（幻身、羽翼、古钟、山峰、六角盾、星冠）
  // =========================================================================

  function drawSilhouette(p, gx, gy, h, sK, col, a) {
    if (a <= 0.03) return;
    p.disc(gx, gy - h * 0.34, 3.8 * sK, col, a);
    p.poly([[gx - 6.5 * sK, gy - h * 0.16], [gx + 6.5 * sK, gy - h * 0.16], [gx + 9 * sK, gy + h * 0.36], [gx - 9 * sK, gy + h * 0.36]], col, a * 0.72);
    p.line(gx - 7 * sK, gy, gx + 7 * sK, gy, WHITE, a * 0.55);
  }

  function drawBell(p, cx, cy, r, pal, a) {
    if (a <= 0.02) return;
    p.poly([
      [cx - r * 0.36, cy - r * 0.9],
      [cx + r * 0.36, cy - r * 0.9],
      [cx + r * 0.88, cy + r * 0.52],
      [cx + r, cy + r * 0.82],
      [cx - r, cy + r * 0.82],
      [cx - r * 0.88, cy + r * 0.52],
    ], pal[1], a * 0.92);
    p.poly([
      [cx - r * 0.25, cy - r * 0.82],
      [cx + r * 0.12, cy - r * 0.82],
      [cx + r * 0.35, cy + r * 0.72],
      [cx - r * 0.55, cy + r * 0.72],
    ], pal[2], a * 0.88);
    p.beam(cx - r, cy + r * 0.82, cx + r, cy + r * 0.82, 2.0, pal[3], a);
    p.disc(cx, cy - r * 1.0, r * 0.22, pal[3], a);
  }

  function drawMountain(p, cx, footY, w, h, pal, a) {
    if (a <= 0.02) return;
    // 左副峰、右副峰、中主峰（立体双斜面）
    p.poly([[cx - w * 0.85, footY], [cx - w * 0.42, footY - h * 0.65], [cx - w * 0.05, footY]], pal[1], a * 0.9);
    p.poly([[cx + w * 0.05, footY], [cx + w * 0.42, footY - h * 0.6], [cx + w * 0.85, footY]], pal[1], a * 0.9);
    p.poly([[cx - w * 0.52, footY], [cx, footY - h], [cx, footY]], pal[2], a);
    p.poly([[cx, footY], [cx, footY - h], [cx + w * 0.52, footY]], pal[1], a * 0.95);
    p.line(cx, footY - h, cx - w * 0.52, footY, pal[3], a);
    p.line(cx, footY - h, cx, footY, WHITE, a * 0.55);
  }

  function drawHexShield(p, cx, cy, r, pal, a) {
    if (a <= 0.02) return;
    var pts = [];
    for (var i = 0; i < 6; i++) {
      var ang = (i * TAU) / 6 - Math.PI / 6;
      pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
    }
    p.poly(pts, pal[0], a * 0.58);
    for (var j = 0; j < 6; j++) {
      p.line(pts[j][0], pts[j][1], pts[(j + 1) % 6][0], pts[(j + 1) % 6][1], j % 2 ? WHITE : pal[2], a);
    }
  }

  function drawMiniCrown(p, cx, cy, s, pal, a) {
    if (a <= 0.02) return;
    p.poly([[cx - 9 * s, cy], [cx - 10 * s, cy - 7 * s], [cx - 4 * s, cy - 3 * s], [cx, cy - 10 * s], [cx + 4 * s, cy - 3 * s], [cx + 10 * s, cy - 7 * s], [cx + 9 * s, cy]], pal[3], a);
    p.beam(cx - 9 * s, cy, cx + 9 * s, cy, 1.8 * s, WHITE, a);
    p.disc(cx, cy - 9 * s, 1.6 * s, WHITE, a);
  }

  function drawMiniBanner(p, bx, footY, h, wave, pal, a) {
    if (a <= 0.02) return;
    var top = footY - h;
    p.beam(bx, footY, bx, top - 3, 1.4, pal[1], a);
    for (var c = 0; c < 5; c++) {
      var u = c / 4, fx = bx + 1 + u * h * 0.5, wy = Math.sin(wave - u * 4) * 2 * u;
      p.beam(fx, top + wy + u * 1.5, fx, top + h * 0.44 * (1 - u * 0.25) + wy, 1.4, c % 2 ? pal[3] : pal[2], a * 0.92);
    }
  }

  function drawWingPair(p, cx, cy, span, flap, pal, a) {
    if (a <= 0.02) return;
    for (var side = -1; side <= 1; side += 2) {
      for (var f = 0; f < 3; f++) {
        var ang = -0.35 - f * 0.32 + flap * 0.15;
        var len = span * (1 - f * 0.18);
        var ex = cx + side * Math.cos(ang) * len, ey = cy + Math.sin(ang) * len;
        var mx = cx + side * Math.cos(ang - 0.16) * len * 0.55, my = cy + Math.sin(ang - 0.16) * len * 0.55;
        var nx = cx + side * Math.cos(ang + 0.16) * len * 0.45, ny = cy + Math.sin(ang + 0.16) * len * 0.45;
        p.poly([[cx + side * 3, cy], [mx, my], [ex, ey], [nx, ny]], f === 0 ? pal[3] : pal[2], a * 0.9);
        p.line(cx + side * 3, cy, ex, ey, WHITE, a * 0.78);
      }
    }
  }

  /** 注册单个 S 级 Buff/Debuff（每个条目拥有专属的 burst 与 persist 像素形体） */
  function registerBuff(cfg) {
    FX.register({
      id: cfg.id,
      category: 'buff',
      buffLabel: cfg.label,
      buffKind: cfg.kind,
      name: cfg.name,
      subtitle: cfg.sub,
      element: cfg.element || 'none',
      elementLabel: cfg.kind === 'debuff' ? '负面状态' : '增益状态',
      targetMode: cfg.target,
      glyph: cfg.glyph,
      accent: cfg.accent,
      tags: cfg.tags || ['<=0.54s 施加爆发', '挂身循环常驻', cfg.kind === 'debuff' ? '负面状态' : '正向增益'],
      desc: cfg.desc,
      duration: 0.54,
      create: function (env) {
        var C = fit(cfg.pal, 5), R = new Rng(env.seed);
        var u = cfg.target === 'self' ? env.origin : env.primaryTarget;
        var sK = env.isPortrait ? 0.86 : 1.06;
        var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
        var lights = new Lights(), t = 0, sent = false;
        return {
          duration: 0.54,
          countParticles: function () { return ps.list.length; },
          update: function (dt) {
            t += dt;
            if (!sent && t >= 0.05) {
              sent = true;
              env.hit({ targetIds: [u.id], skin: cfg.skin || (cfg.kind === 'debuff' ? 'burn' : 'gold'), badge: cfg.badge || cfg.label });
              lights.add(u.x, u.y, 44 * sK, C[2], 0.46, 0.24);
              for (var i = 0; i < 44; i++) {
                var a = R.range(0, TAU), sp = R.range(60, 215) * sK;
                ps.spawn(i % 2 ? P.STAR : P.SPARK, u.x + R.range(-8, 8), u.y + R.range(-10, 10), Math.cos(a) * sp, Math.sin(a) * sp - 35, R.range(0.16, 0.36), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.0));
              }
            }
            ps.update(dt); lights.update(dt);
          },
          drawBack: function (p) {
            var k = clamp(t / 0.5), fk = 1 - smooth(0.32, 0.54, t);
            if (cfg.burstBack) cfg.burstBack(p, t, k, fk, u, C, sK);
            else band(p, u.x, u.footY, (10 + 22 * ease.outCubic(k)) * sK, 0.24, 3.2 * fk, fk, C, function (g) { return Math.sin(g) < 0; });
            ps.draw(p, 'back');
          },
          draw: function (p) {
            var k = clamp(t / 0.5), fk = 1 - smooth(0.32, 0.54, t);
            cfg.burstFront(p, t, k, fk, u, C, sK);
            ps.draw(p, 'front'); lights.draw(p);
          },
        };
      },
      createPersistent: function (env) {
        var C = fit(cfg.pal, 5);
        return {
          countParticles: function () { return 6; },
          drawBack: function (p, t, anc) {
            if (cfg.persistBack) cfg.persistBack(p, t, anc, C);
            else band(p, anc.x, anc.footY, anc.w * 0.58, 0.22, 1.6, 0.62, C, function (g) { return Math.sin(g) < 0; });
          },
          draw: function (p, t, anc) {
            cfg.persistFront(p, t, anc, C);
          },
        };
      },
    });
  }

  // ==================== 一、特质与流派核心正向增益（自身） ====================

  // 1. 初见（正向自身 Buff！开战 2s 闪避 +600% · 惊鸿一瞥银青身法三重幻影！）
  registerBuff({
    id: 'buff.chujian', name: 'Buff·初见(正向)', label: '初见·极闪', glyph: '初',
    sub: '正向开战特质 · 2秒+600%极限闪避', accent: '#67e8f9', skin: 'ice', target: 'self', kind: 'buff',
    pal: ['#083344', '#0891b2', '#22d3ee', '#cffafe', '#ffffff'],
    tags: ['正向自身增益', '三重银青惊鸿残影', '开战2秒+600%闪避'],
    desc: '惊鸿一瞥占先机（正向特质 Buff）：开战后 2 秒内闪避骤增 600%！身周幻出三重轻灵银青身法虚影与飞羽月弧！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sh = 24 * sK * Math.sin(ease.outCubic(k) * Math.PI);
      drawSilhouette(p, u.x - sh, u.y, 32 * sK, sK, C[2], fk * 0.85);
      drawSilhouette(p, u.x + sh, u.y, 32 * sK, sK, C[3], fk * 0.85);
      drawWingPair(p, u.x, u.y - 4 * sK, 22 * sK * ease.outBack(clamp(t / 0.14)), Math.sin(t * 24), C, fk);
      p.ring(u.x, u.y, (10 + 26 * ease.outCubic(k)) * sK, 2.4 * fk, WHITE, fk * 0.85);
    },
    persistFront: function (p, t, anc, C) {
      var sh = Math.sin(t * 8) * 11;
      drawSilhouette(p, anc.x - sh, anc.y, anc.h * 0.78, 0.72, C[2], 0.52);
      drawSilhouette(p, anc.x + sh, anc.y, anc.h * 0.78, 0.72, C[3], 0.52);
      sparkle(p, anc.x, anc.headY - 8, 4.5, WHITE, C[2], 0.9);
    },
  });

  // 2. 欲速则不达（自身常驻双刃剑状态！+100% 极速残影 + -50% 增伤/治疗锁锋禁印）
  registerBuff({
    id: 'buff.yusuzebuda', name: 'Buff·欲速则不达', label: '欲速不达', glyph: '速',
    sub: '自身双刃特质 · 行速+100%但减伤留1血', accent: '#38bdf8', skin: 'void', target: 'self', kind: 'buff',
    pal: ['#0f172a', '#0284c7', '#38bdf8', '#fb923c', '#ffffff'],
    tags: ['自身常驻双刃态', '疾电风轮+100%行速', '暗橙断锋留1血印'],
    desc: '疾行易蹶，躁进难终（自身特质态）：行动速度飙升 100%（青电疾风轮），但增伤与治疗减半且无法斩杀留 1 血（暗橙锁锋刃）！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      // 左侧疾速青电双风翼 + 右侧被锁链压住的暗橙钝剑（一正一反极具叙事感！）
      for (var w = 0; w < 3; w++) {
        var a = t * 18 + (w * TAU) / 3, r = 22 * sK;
        p.beam(u.x + Math.cos(a) * r, u.y + Math.sin(a) * r * 0.5, u.x + Math.cos(a - 0.8) * r, u.y + Math.sin(a - 0.8) * r * 0.5, 2.8 * fk * sK, C[2], fk);
      }
      drawPixelSword(p, u.x, u.y, 26 * sK, -0.75, fit(['#431407', '#9a3412', '#ea580c', '#fb923c', '#ffffff'], 5), fk * 0.85, 0.9);
      drawPixelChain(p, u.x - 16 * sK, u.y - 6 * sK, u.x + 16 * sK, u.y + 6 * sK, 2, fit(['#431407', '#c2410c', '#fb923c', '#fde047', '#ffffff'], 5), fk, 4.5 * sK);
    },
    persistFront: function (p, t, anc, C) {
      var a = t * 9, r = anc.w * 0.58;
      p.beam(anc.x + Math.cos(a) * r, anc.y + Math.sin(a) * 8, anc.x + Math.cos(a - 0.9) * r, anc.y + Math.sin(a - 0.9) * 8, 2.0, C[2], 0.9);
      p.beam(anc.x + Math.cos(a + Math.PI) * r, anc.y + Math.sin(a + Math.PI) * 8, anc.x + Math.cos(a + Math.PI - 0.9) * r, anc.y + Math.sin(a + Math.PI - 0.9) * 8, 2.0, C[3], 0.85);
    },
  });

  // 3. 我要打十个（补齐真实特质 Buff！以一敌多，赤金十方战刃环与血战虎威）
  registerBuff({
    id: 'buff.woyaodashige', name: 'Buff·我要打十个', label: '打十个×N', glyph: '十',
    sub: '多敌特质 · 每多1敌增伤/免伤+10点', accent: '#f97316', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#431407', '#c2410c', '#f97316', '#fde047', '#ffffff'],
    tags: ['一夫当关十刃环', '以一敌多增伤免伤', '赤金霸气常驻'],
    desc: '一夫当关，万夫莫开：敌方存活超过 1 名时激活，十道赤金短锋成环护体向外怒张，每多一敌增伤与免伤同步飙升！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var r = (14 + 14 * ease.outBack(clamp(t / 0.14))) * sK;
      for (var i = 0; i < 10; i++) {
        var a = t * 4 + (i * TAU) / 10;
        drawPixelSword(p, u.x + Math.cos(a) * r, u.y + Math.sin(a) * r * 0.72, 13 * sK, a, C, fk, 0.85);
      }
      p.ring(u.x, u.y, r * 0.85, 2.6 * fk, WHITE, fk * 0.8);
    },
    persistFront: function (p, t, anc, C) {
      var r = anc.w * 0.62;
      for (var i = 0; i < 6; i++) {
        var a = t * 2.5 + (i * TAU) / 6;
        drawPixelSword(p, anc.x + Math.cos(a) * r, anc.y + Math.sin(a) * anc.h * 0.36, 10, a, C, 0.88, 0.8);
      }
    },
  });

  // 4. 单挑王（补齐真实特质 Buff！1v1 孤锋对决 · 紫金王冠 + 双交叉王者圣剑）
  registerBuff({
    id: 'buff.dantiaowang', name: 'Buff·单挑王', label: '单挑王', glyph: '王',
    sub: '单挑特质 · 1v1增伤/免伤/暴伤/行速+20点', accent: '#facc15', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#3b0764', '#9333ea', '#f59e0b', '#fde047', '#ffffff'],
    tags: ['孤锋紫金王者冠', '双圣剑交叉战徽', '1v1全项大增幅'],
    desc: '孤锋所向，舍我其谁：双方各仅余 1 人单挑时降临紫金王者皇冠与双剑交叉决斗徽记，攻防暴速全维暴涨！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sc = ease.outBack(clamp(t / 0.14));
      drawPixelSword(p, u.x, u.y, 32 * sK * sc, -0.78, C, fk, 1.1);
      drawPixelSword(p, u.x, u.y, 32 * sK * sc, -2.36, C, fk, 1.1);
      drawMiniCrown(p, u.x, u.headY - 8 * sK, 1.15 * sK * sc, C, fk);
    },
    persistFront: function (p, t, anc, C) {
      drawMiniCrown(p, anc.x, anc.headY - 7, 0.9, C, 0.95);
      sparkle(p, anc.x - anc.w * 0.45, anc.y, 3.5, WHITE, C[3], 0.85);
      sparkle(p, anc.x + anc.w * 0.45, anc.y, 3.5, WHITE, C[2], 0.85);
    },
  });

  // 5. 生机绽放（精确还原：直疗蓄能翠金仙莲 + 夺生翠金术法花雨爆发！）
  registerBuff({
    id: 'buff.shengjizhanfang', name: 'Buff·生机绽放', label: '生机绽放', glyph: '绽',
    sub: '灵阶特质 · 直疗蓄能每秒全敌术伤', accent: '#4ade80', skin: 'heal', target: 'self', kind: 'buff',
    pal: ['#052e16', '#16a34a', '#4ade80', '#fde047', '#ffffff'],
    tags: ['翠金枯荣双色大莲', '溢出直疗蓄能花雨', '每秒爆射全敌术伤'],
    desc: '枯荣一脉，春生亦可夺生：直接治疗（含溢出）100% 积入翠金仙莲，每秒消耗全部层数化作锐利翠金花雨轰炸敌方全体！',
    burstBack: function (p, t, k, fk, u, C, sK) {
      drawPixelLotus(p, u.x, u.footY - 2, 26 * sK, 10 * sK, 8, t * 2.6, C, fk, ease.outBack(clamp(t / 0.14)));
    },
    burstFront: function (p, t, k, fk, u, C, sK) {
      // 8 片翠金夺生尖瓣向外爆发飞射
      for (var i = 0; i < 8; i++) {
        var a = (i * TAU) / 8 + t * 4, r = (8 + 26 * ease.outCubic(k)) * sK;
        var px = u.x + Math.cos(a) * r, py = u.y + Math.sin(a) * r;
        p.poly([[px + Math.cos(a) * 5 * sK, py + Math.sin(a) * 5 * sK], [px - Math.sin(a) * 2.5 * sK, py + Math.cos(a) * 2.5 * sK], [px - Math.cos(a) * 4 * sK, py - Math.sin(a) * 4 * sK], [px + Math.sin(a) * 2.5 * sK, py - Math.cos(a) * 2.5 * sK]], i % 2 ? C[3] : C[2], fk);
      }
      if (k < 0.3) flare(p, u.x, u.y, 26 * sK * (1 - k / 0.3), 1 - k / 0.3, C);
    },
    persistBack: function (p, t, anc, C) { drawPixelLotus(p, anc.x, anc.footY - 2, anc.w * 0.62, 7, 8, t * 1.2, C, 0.78, 1); },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 4; i++) {
        var a = t * 3.4 + (i * TAU) / 4;
        sparkle(p, anc.x + Math.cos(a) * anc.w * 0.55, anc.y + Math.sin(a) * 12, 3.8, WHITE, i % 2 ? C[3] : C[2], 0.9);
      }
    },
  });

  // 6. 擎天（补齐第一阶段！受击叠层上限 50，每层双抗 +1% · 铜金擎天石柱镇立）
  registerBuff({
    id: 'buff.qingtian', name: 'Buff·擎天', label: '擎天×50', glyph: '擎',
    sub: '灵阶特质一段 · 受击叠双抗(上限50层)', accent: '#eab308', skin: 'shield', target: 'self', kind: 'buff',
    pal: ['#291806', '#92400e', '#eab308', '#fef08a', '#ffffff'],
    tags: ['铜金擎天巨柱虚影', '受击叠层双抗+1%', '满50层开启擎天之怒'],
    desc: '万刃不移：每段敌伤实际扣盾或扣血叠加 1 层「擎天」（双抗 +1%，上限 50 层），身侧矗立沉雄铜金擎天巨柱！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var h = 44 * sK * ease.outBack(clamp(t / 0.14));
      p.poly([[u.x - 16 * sK, u.footY], [u.x - 12 * sK, u.footY - h], [u.x - 8 * sK, u.footY]], C[2], fk * 0.9);
      p.poly([[u.x + 8 * sK, u.footY], [u.x + 12 * sK, u.footY - h], [u.x + 16 * sK, u.footY]], C[2], fk * 0.9);
      drawHexShield(p, u.x, u.y, 20 * sK * ease.outBack(clamp(t / 0.14)), C, fk);
    },
    persistFront: function (p, t, anc, C) {
      drawHexShield(p, anc.x, anc.y, anc.w * 0.56, C, 0.52);
      p.beam(anc.x - anc.w * 0.5, anc.footY, anc.x - anc.w * 0.5, anc.headY + 4, 2.0, C[2], 0.72);
      p.beam(anc.x + anc.w * 0.5, anc.footY, anc.x + anc.w * 0.5, anc.headY + 4, 2.0, C[2], 0.72);
    },
  });

  // 7. 擎天之怒（第二阶段！叠满开启+普攻叠至10层，附加双抗10%物理威力 · 赤金狂雷火柱！）
  registerBuff({
    id: 'buff.qingtian-zhinu', name: 'Buff·擎天之怒', label: '擎天之怒×10', glyph: '怒',
    sub: '灵阶特质二段 · 普攻附双抗10%物威', accent: '#f97316', skin: 'burn', target: 'self', kind: 'buff',
    pal: ['#3b0a04', '#dc2626', '#f97316', '#fde047', '#ffffff'],
    tags: ['擎天怒焰真火舌', '赤金掣天狂雷', '普攻附双抗物理威力'],
    desc: '掣天反击：擎天叠满 50 层触发「擎天之怒」，每次普攻叠层（上限 10），附带双抗之和 10% 的赤金狂雷物理重击！',
    burstBack: function (p, t, k, fk, u, C, sK) {
      for (var f = -1; f <= 1; f++) drawFlame(p, u.x + f * 10 * sK, u.footY + 2, 6 * sK, (24 + (1 - Math.abs(f)) * 10) * sK, C, t * 22 + f * 2, fk, f + 2);
    },
    burstFront: function (p, t, k, fk, u, C, sK) {
      var R = new Rng(101 + Math.floor(t * 25));
      var b1 = zigzag(R, u.x - 14 * sK, u.headY - 12 * sK, u.x + 14 * sK, u.footY - 4, 0.32, 0.42);
      strokeBolt(p, b1, 2.4 * fk * sK, C, fk);
      p.ring(u.x, u.y, (10 + 28 * ease.outCubic(k)) * sK, 3.2 * fk, C[3], fk);
    },
    persistBack: function (p, t, anc, C) { drawFlame(p, anc.x, anc.footY + 2, 6, 20, C, t * 15, 0.85, 1); },
    persistFront: function (p, t, anc, C) {
      var tick = Math.floor(t * 10);
      p.line(anc.x - anc.w * 0.5, anc.y - 6, anc.x + Math.sin(tick) * 6, anc.y, C[3], 0.9);
      p.line(anc.x + Math.sin(tick) * 6, anc.y, anc.x + anc.w * 0.5, anc.y + 6, WHITE, 0.9);
    },
  });

  // 8. 移形（青紫三重身法残影 + 空间折跃微弧）
  registerBuff({
    id: 'buff.yixing', name: 'Buff·移形', label: '移形', glyph: '移',
    sub: '位移核心 · +100%闪避与斩玉/瞬闪联动', accent: '#c084fc', skin: 'void', target: 'self', kind: 'buff',
    pal: ['#2e1065', '#7e22ce', '#c084fc', '#67e8f9', '#ffffff'],
    desc: '腾挪移形：闪避大幅提升，并触发斩玉变招踏云、瞬闪击杀重置与剑与心无视威胁选敌！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sh = 20 * sK * Math.sin(k * Math.PI);
      drawSilhouette(p, u.x - sh, u.y, 32 * sK, sK, C[2], fk * 0.85);
      drawSilhouette(p, u.x + sh, u.y, 32 * sK, sK, C[3], fk * 0.85);
    },
    persistFront: function (p, t, anc, C) {
      var sh = Math.sin(t * 7) * 9;
      drawSilhouette(p, anc.x - sh, anc.y, anc.h * 0.72, 0.68, C[2], 0.48);
      drawSilhouette(p, anc.x + sh, anc.y, anc.h * 0.72, 0.68, C[3], 0.48);
    },
  });

  // 9. 势不可挡（破军自带 5 层减伤 · 五颗烈焰拖尾鎏金战珠公转）
  registerBuff({
    id: 'buff.shibukedang', name: 'Buff·势不可挡', label: '势不可挡×5', glyph: '势',
    sub: '破军霸气 · 5层免伤每秒衰减1层', accent: '#f59e0b', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#451a03', '#c2410c', '#f59e0b', '#fef08a', '#ffffff'],
    desc: '破军蓄起五层势不可挡霸气（每层免伤 +20 点，每秒减 1 层），五颗拖尾烈金战珠疾速绕身！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var r = (12 + 16 * ease.outBack(clamp(t / 0.14))) * sK;
      for (var i = 0; i < 5; i++) {
        var a = t * 10 + (i * TAU) / 5, px = u.x + Math.cos(a) * r, py = u.y + Math.sin(a) * r * 0.55;
        p.beam(u.x + Math.cos(a - 0.55) * r, u.y + Math.sin(a - 0.55) * r * 0.55, px, py, 3.0 * fk * sK, C[2], fk * 0.85);
        p.circle(px, py, 3.2 * sK, C[3], fk);
        p.dot(px, py, WHITE, fk);
      }
    },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 5; i++) {
        var a = t * 4.2 + (i * TAU) / 5, rx = anc.w * 0.58, ry = 10;
        var px = anc.x + Math.cos(a) * rx, py = anc.y + Math.sin(a) * ry;
        p.line(anc.x + Math.cos(a - 0.45) * rx, anc.y + Math.sin(a - 0.45) * ry, px, py, C[2], 0.8);
        p.circle(px, py, 2.2, i % 2 ? WHITE : C[3], 0.94);
      }
    },
  });

  // 10. 碎罡（自身碎甲化煞：-400 抗性换煞力/罡锋 · 碎裂护甲块飞散 + 猩红聚煞）
  registerBuff({
    id: 'buff.sui-gang', name: 'Buff·碎罡', label: '碎罡', glyph: '碎',
    sub: '舍身碎甲 · 抗性-400化煞力与罡锋', accent: '#e11d48', skin: 'burn', target: 'self', kind: 'buff',
    pal: ['#3b0714', '#9f1239', '#e11d48', '#fda4af', '#ffffff'],
    desc: '碎甲化煞，舍身撼岳：主动震碎周身护甲（抗性 -400）以换取极致的煞力物攻与罡锋暴击！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      for (var i = 0; i < 6; i++) {
        var a = (i * TAU) / 6 + 0.4, r = (8 + 22 * ease.outCubic(k)) * sK;
        var sx = u.x + Math.cos(a) * r, sy = u.y + Math.sin(a) * r;
        p.poly([[sx - 3 * sK, sy - 2 * sK], [sx + 3 * sK, sy - 3 * sK], [sx + 2 * sK, sy + 3 * sK]], i % 2 ? C[2] : C[3], fk);
      }
      drawBaguaArray(p, u.x, u.footY, 24 * sK, 6.5 * sK, -t * 6, C[2], WHITE, fk, 6);
    },
    persistFront: function (p, t, anc, C) {
      drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.64, 5.5, -t * 2.2, C[1], C[2], 0.78, 6);
    },
  });

  // 11. 煞力（碎罡转化物攻 · 暗红煞焰真火舌喷涌）
  registerBuff({
    id: 'buff.sha-li', name: 'Buff·煞力', label: '煞力', glyph: '煞',
    sub: '碎罡转化 · 抗性30%转为物理攻击', accent: '#ef4444', skin: 'burn', target: 'self', kind: 'buff',
    pal: ['#2e050a', '#991b1b', '#ef4444', '#fde047', '#ffffff'],
    desc: '碎甲所化澎湃血煞之力，按损耗抗性大幅提升物理攻击，脚底熊熊涌起猩红煞焰火舌！',
    burstBack: function (p, t, k, fk, u, C, sK) {
      for (var f = -1; f <= 1; f++) drawFlame(p, u.x + f * 9 * sK, u.footY + 2, 5.5 * sK, (22 + (1 - Math.abs(f)) * 9) * sK, C, t * 20 + f * 2, fk, f + 3);
    },
    burstFront: function (p, t, k, fk, u, C, sK) {
      p.ring(u.x, u.y, (8 + 24 * ease.outCubic(k)) * sK, 2.8 * fk, C[2], fk);
    },
    persistFront: function (p, t, anc, C) {
      drawFlame(p, anc.x - anc.w * 0.35, anc.footY + 1, 4.0, 15, C, t * 14, 0.85, 1);
      drawFlame(p, anc.x + anc.w * 0.35, anc.footY + 1, 4.0, 15, C, t * 14 + 2, 0.85, 2);
    },
  });

  // 12. 罡锋（碎罡转化命中与暴击 · 四柄白金寒锋小剑交错旋转）
  registerBuff({
    id: 'buff.gang-feng', name: 'Buff·罡锋', label: '罡锋', glyph: '锋',
    sub: '碎罡转化 · 损血化命中与暴击', accent: '#e2e8f0', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#1e293b', '#64748b', '#e2e8f0', '#fef08a', '#ffffff'],
    desc: '已损气血凝作凌厉罡锋（提升命中与暴击），四柄实体银白小剑绕体飞旋寒芒四射！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      for (var i = 0; i < 4; i++) {
        var a = t * 9 + (i * TAU) / 4, r = 22 * sK;
        drawPixelSword(p, u.x + Math.cos(a) * r, u.y + Math.sin(a) * r * 0.65, 18 * sK, a + Math.PI * 0.5, C, fk, 0.9);
      }
    },
    persistFront: function (p, t, anc, C) {
      for (var i = 0; i < 3; i++) {
        var a = t * 4 + (i * TAU) / 3;
        drawPixelSword(p, anc.x + Math.cos(a) * anc.w * 0.55, anc.y + Math.sin(a) * 11, 13, a + Math.PI * 0.5, C, 0.9, 0.85);
      }
    },
  });

  // 13. 嘲讽（实体玄铜古钟浮空镇场 + 双重怒吼震荡金波）
  registerBuff({
    id: 'buff.taunt', name: 'Buff·嘲讽', label: '嘲讽', glyph: '嘲',
    sub: '高额仇恨 · 玄铜古钟引敌集火', accent: '#eab308', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#422006', '#a16207', '#eab308', '#fef08a', '#ffffff'],
    desc: '怒喝惊四野，引敌向吾身：玄铜古钟悬顶轰鸣，每层提供高额威胁吸引全体敌人集火！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawBell(p, u.x, u.headY - 12 * sK, 11 * sK * ease.outBack(clamp(t / 0.14)), C, fk);
      p.ring(u.x, u.y, (10 + 30 * ease.outCubic(k)) * sK, 3.0 * fk, C[3], fk);
    },
    persistFront: function (p, t, anc, C) {
      drawBell(p, anc.x, anc.headY - 10, 7.5, C, 0.92);
      p.ring(anc.x, anc.y, anc.w * (0.48 + ((t * 0.6) % 0.35)), 1.2, C[2], 0.55 * (1 - ((t * 0.6) % 0.35) / 0.35));
    },
  });

  // 14. 天罡（天罡断岳 5s 引导受击叠层 · 蓄力天罡竖刀虚影 + 金罡星环）
  registerBuff({
    id: 'buff.tiangang', name: 'Buff·天罡', label: '天罡×N', glyph: '罡',
    sub: '天罡断岳蓄力 · 受击叠增伤/免伤', accent: '#fef3c7', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#451a03', '#b45309', '#f59e0b', '#fef08a', '#ffffff'],
    desc: '天罡断岳 5 秒引导期间每次受击叠加 1 层天罡（增伤/免伤 +10 点），斩落瞬间倾泻毁天灭地加伤！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawPixelSword(p, u.x, u.y - 4 * sK, 36 * sK * ease.outBack(clamp(t / 0.14)), -Math.PI * 0.5, C, fk, 1.3);
      drawBaguaArray(p, u.x, u.footY, 26 * sK, 7 * sK, t * 5, C[3], WHITE, fk, 8);
    },
    persistFront: function (p, t, anc, C) {
      drawPixelSword(p, anc.x, anc.headY - 12, 18, -Math.PI * 0.5, C, 0.9, 1.0);
      drawBaguaArray(p, anc.x, anc.footY, anc.w * 0.62, 5, t * 2, C[2], WHITE, 0.72, 8);
    },
  });

  // 15. 甘露（顶悬小祥云 + 滴落甘露珠与脚下小玉莲）
  registerBuff({
    id: 'buff.ganlu', name: 'Buff·甘露', label: '甘露', glyph: '露',
    sub: '持续回春 · 祥云玉露每秒回血', accent: '#38bdf8', skin: 'heal', target: 'self', kind: 'buff',
    pal: ['#083344', '#0284c7', '#38bdf8', '#a7f3d0', '#ffffff'],
    desc: '天降甘露润物无声：青玉小祥云悬顶持续垂落晶莹甘露珠，每秒回复气血！',
    burstBack: function (p, t, k, fk, u, C, sK) { drawPixelLotus(p, u.x, u.footY - 2, 20 * sK, 7 * sK, 6, t * 2, C, fk, ease.outBack(clamp(t / 0.14))); },
    burstFront: function (p, t, k, fk, u, C, sK) {
      var cy = u.headY - 14 * sK;
      p.disc(u.x, cy, 9 * sK, C[2], fk * 0.85);
      p.disc(u.x - 8 * sK, cy + 2, 6.5 * sK, C[3], fk * 0.75);
      p.disc(u.x + 8 * sK, cy + 2, 6.5 * sK, C[3], fk * 0.75);
      for (var d = -1; d <= 1; d++) {
        var dy = cy + 6 + ((t * 90 + (d + 1) * 14) % 36) * sK;
        p.beam(u.x + d * 7 * sK, dy - 4, u.x + d * 7 * sK, dy + 2, 1.8 * sK, WHITE, fk);
      }
    },
    persistFront: function (p, t, anc, C) {
      var cy = anc.headY - 10;
      p.disc(anc.x, cy, 6, C[2], 0.8);
      p.disc(anc.x - 5, cy + 1, 4.5, C[3], 0.72);
      p.disc(anc.x + 5, cy + 1, 4.5, C[3], 0.72);
      var dy = cy + 4 + ((t * 28) % (anc.h * 0.75));
      p.dot(anc.x + Math.sin(t * 5) * 4, dy, WHITE, 0.92);
    },
  });

  // 16. 破阵子（身侧飘扬小战旗 + 赤金军威音波环）
  registerBuff({
    id: 'buff.pozhen', name: 'Buff·破阵子', label: '破阵子', glyph: '歌',
    sub: '全军战歌 · 伤害加成+40点', accent: '#fbbf24', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#3b0a0a', '#b91c1c', '#ea580c', '#fde047', '#ffffff'],
    desc: '一曲破阵壮军威：身侧飘扬赤金小战旗并散发鎏金战鼓音波，大幅提升伤害！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawMiniBanner(p, u.x - 12 * sK, u.footY, 38 * sK * ease.outBack(clamp(t / 0.14)), t * 22, C, fk);
      p.ring(u.x, u.y, (10 + 26 * ease.outCubic(k)) * sK, 2.8 * fk, C[3], fk);
    },
    persistFront: function (p, t, anc, C) {
      drawMiniBanner(p, anc.x - anc.w * 0.48, anc.footY, 22, t * 10, C, 0.92);
    },
  });

  // 17. 归虚（双层逆旋紫白六角绝尘棱光晶盾）
  registerBuff({
    id: 'buff.guixu', name: 'Buff·归虚', label: '归虚', glyph: '虚',
    sub: '3秒绝尘护盾 · 巨额免伤与符阵减伤', accent: '#c084fc', skin: 'shield', target: 'self', kind: 'buff',
    pal: ['#1c0936', '#6b21a8', '#c084fc', '#e9d5ff', '#ffffff'],
    desc: '一念归虚绝尘机，万法符阵尽消弥：紫白双层六角棱光晶盾 3 秒内大幅豁免一切常规与符阵伤害！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var r = 24 * sK * ease.outBack(clamp(t / 0.12));
      drawHexShield(p, u.x, u.y, r, C, fk);
      drawBaguaArray(p, u.x, u.y, r * 0.78, r * 0.78, -t * 7, C[3], WHITE, fk * 0.9, 6);
    },
    persistFront: function (p, t, anc, C) {
      var r = Math.max(anc.w, anc.h) * 0.54;
      drawHexShield(p, anc.x, anc.y, r, C, 0.72);
      drawBaguaArray(p, anc.x, anc.y, r * 0.75, r * 0.75, -t * 2.2, C[3], WHITE, 0.65, 6);
    },
  });

  // 18. 行进速率（跃迁配套全队提速 · 双青羽疾风弧线）
  registerBuff({
    id: 'buff.xingjin-sulv', name: 'Buff·行进速率', label: '行速↑', glyph: '速',
    sub: '疾风加速 · 行动速度大幅提升', accent: '#2dd4bf', skin: 'heal', target: 'self', kind: 'buff',
    pal: ['#042f2e', '#0d9488', '#2dd4bf', '#99f6e4', '#ffffff'],
    desc: '青金双翼迅风绕身流转，大幅加快角色行动与吟唱节奏！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawWingPair(p, u.x, u.footY - 12 * sK, 24 * sK * ease.outBack(clamp(t / 0.14)), Math.sin(t * 28), C, fk);
    },
    persistFront: function (p, t, anc, C) {
      drawWingPair(p, anc.x, anc.footY - 8, 12, Math.sin(t * 10), C, 0.85);
    },
  });

  // 19. 剑意（养剑术核心 · 5 柄冰蓝白金实体飞剑剑尖朝天悬停蓄锐！）
  registerBuff({
    id: 'buff.jianyi', name: 'Buff·剑意(养剑)', label: '剑意×5', glyph: '剑',
    sub: '养剑蓄锋 · 每层+30%物攻/暴击/暴伤', accent: '#7dd3fc', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#0c2a42', '#0284c7', '#7dd3fc', '#fde047', '#ffffff'],
    desc: '匣中养剑蓄绝锋：每 1 秒未造直伤叠 1 层剑意，五柄冰蓝白金实体飞剑环身悬停蓄势，直伤出手全数爆发！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sc = ease.outBack(clamp(t / 0.14));
      for (var i = -2; i <= 2; i++) {
        var sx = u.x + i * 9 * sK, sy = u.headY - (10 - Math.abs(i) * 3) * sK;
        drawPixelSword(p, sx, sy, (22 - Math.abs(i) * 2.5) * sK * sc, -Math.PI * 0.5 + i * 0.12, C, fk, 0.95);
      }
    },
    persistFront: function (p, t, anc, C) {
      for (var i = -1; i <= 1; i++) {
        var sx = anc.x + i * 11, sy = anc.headY - 10 + Math.sin(t * 4 + i) * 2;
        drawPixelSword(p, sx, sy, 14, -Math.PI * 0.5 + i * 0.15, C, 0.92, 0.85);
      }
    },
  });

  // 20. 蓄意（受击积伤待发 · 炽白鎏金向心脉动裂星核）
  registerBuff({
    id: 'buff.xuyi', name: 'Buff·蓄意', label: '蓄意蓄能', glyph: '蓄',
    sub: '灵阶特质 · 积伤超上限爆发真伤', accent: '#fef08a', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#422006', '#ca8a04', '#fde047', '#ffffff', '#ffffff'],
    desc: '蓄锐千重，一发千钧：承伤 100% 积为炽白鎏金蓄意星核，层数超过最大生命时命中引爆全阵真伤！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var pulse = 1 + 0.25 * Math.sin(t * 30);
      p.disc(u.x, u.y, 10 * sK * pulse * fk, C[2], fk * 0.88);
      p.disc(u.x, u.y, 5.5 * sK * pulse * fk, WHITE, fk);
      for (var i = 0; i < 6; i++) {
        var a = t * 8 + (i * TAU) / 6, r = (28 * (1 - k * 0.55)) * sK;
        p.beam(u.x + Math.cos(a) * r, u.y + Math.sin(a) * r, u.x + Math.cos(a) * 8 * sK, u.y + Math.sin(a) * 8 * sK, 1.8 * fk, WHITE, fk * 0.88);
      }
    },
    persistFront: function (p, t, anc, C) {
      var s = 5 + Math.sin(t * 9) * 1.6;
      sparkle(p, anc.x, anc.y, s, WHITE, C[2], 0.95);
      p.ring(anc.x, anc.y, 11 + Math.sin(t * 7) * 2, 1.3, C[2], 0.78);
    },
  });

  // 21. 惊鸿（补齐！三阶剑技自身 Buff：+攻速/+普攻/+破招 · 寒蓝剑羽双翼）
  registerBuff({
    id: 'buff.jinghong', name: 'Buff·惊鸿', label: '惊鸿×20', glyph: '鸿',
    sub: '三阶剑意 · 攻速/普攻/破招大增', accent: '#38bdf8', skin: 'ice', target: 'self', kind: 'buff',
    pal: ['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'],
    desc: '惊鸿照水掠寒芒：背后展开银蓝实体剑羽双翼，大幅强化攻速、普攻威力与破招！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawWingPair(p, u.x, u.y - 4 * sK, 28 * sK * ease.outBack(clamp(t / 0.14)), Math.sin(t * 26), C, fk);
    },
    persistFront: function (p, t, anc, C) {
      drawWingPair(p, anc.x, anc.y - 2, 16, Math.sin(t * 7), C, 0.88);
    },
  });

  // 22. 负岳（补齐！三阶体修自身 Buff：反伤 + 防御 + 仇恨 · 背负三峰古岳）
  registerBuff({
    id: 'buff.fuyue', name: 'Buff·负岳', label: '负岳×25', glyph: '岳',
    sub: '三阶重守 · 背负古岳反伤+防御', accent: '#d97706', skin: 'shield', target: 'self', kind: 'buff',
    pal: ['#291806', '#92400e', '#d97706', '#fef3c7', '#ffffff'],
    desc: '身负千岳镇狂澜：背后沉稳浮现三峰玄黄古岳，来锋几重还几重！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawMountain(p, u.x, u.footY, 34 * sK, 32 * sK * ease.outBack(clamp(t / 0.14)), C, fk * 0.92);
    },
    persistBack: function (p, t, anc, C) { drawMountain(p, anc.x, anc.footY, anc.w * 0.95, anc.h * 0.65, C, 0.65); },
    persistFront: function (p, t, anc, C) { p.ring(anc.x, anc.y, anc.w * 0.56, 1.3, C[2], 0.65); },
  });

  // 23. 坚决（补齐！金背撼岳甲第一阶段：受击叠 30 层双抗 · 黑金锻甲盾片）
  registerBuff({
    id: 'buff.jianjue', name: 'Buff·坚决', label: '坚决×30', glyph: '坚',
    sub: '追忆装备 · 受击叠双抗(上限30层)', accent: '#a8a29e', skin: 'shield', target: 'self', kind: 'buff',
    pal: ['#1c1917', '#57534e', '#d97706', '#fef08a', '#ffffff'],
    desc: '金背撼岳甲被动一段：受击逐层叠加玄铁鎏金盾甲（每层双抗 +1%，满 30 层升华为参天决意）！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sc = ease.outBack(clamp(t / 0.14));
      drawHexShield(p, u.x, u.y, 22 * sK * sc, C, fk);
      drawHexShield(p, u.x, u.y, 13 * sK * sc, C, fk * 0.95);
    },
    persistFront: function (p, t, anc, C) { drawHexShield(p, anc.x, anc.y, anc.w * 0.54, C, 0.72); },
  });

  // 24. 参天决意（补齐！金背撼岳甲满层永久态 · 参天三峰金岳 + 行动全敌震击）
  registerBuff({
    id: 'buff.cantian-jueyi', name: 'Buff·参天决意', label: '参天决意', glyph: '参',
    sub: '追忆装备满层 · 每次行动全敌土震', accent: '#f59e0b', skin: 'gold', target: 'self', kind: 'buff',
    pal: ['#291806', '#b45309', '#f59e0b', '#fef08a', '#ffffff'],
    desc: '金背撼岳甲坚决满 30 层觉醒：背后升起参天金岳虚影，每次行动完成以双抗 20% 震击敌方全体！',
    burstBack: function (p, t, k, fk, u, C, sK) { drawMountain(p, u.x, u.footY, 40 * sK, 42 * sK * ease.outBack(clamp(t / 0.14)), C, fk); },
    burstFront: function (p, t, k, fk, u, C, sK) {
      p.ring(u.x, u.footY - 4, (12 + 34 * ease.outCubic(k)) * sK, 3.6 * fk, C[3], fk);
      sparkle(p, u.x, u.headY - 12 * sK, 7 * sK * fk, WHITE, C[3], fk);
    },
    persistBack: function (p, t, anc, C) { drawMountain(p, anc.x, anc.footY, anc.w * 1.15, anc.h * 0.85, C, 0.78); },
    persistFront: function (p, t, anc, C) { sparkle(p, anc.x, anc.headY - 11, 5, WHITE, C[3], 0.92); },
  });

  // 25. 天枢（修正真源！苍梧天枢杖【玄枢衍法】：施放术法叠 10 层，每层+5%技能增幅 · 北斗星枢盘）
  registerBuff({
    id: 'buff.tianshu', name: 'Buff·天枢(玄枢衍法)', label: '天枢×10', glyph: '枢',
    sub: '追忆法杖 · 施法叠层每层+5%技能增幅', accent: '#93c5fd', skin: 'ice', target: 'self', kind: 'buff',
    pal: ['#172554', '#1d4ed8', '#60a5fa', '#fef08a', '#ffffff'],
    desc: '苍梧天枢杖【玄枢衍法】：每次施放主动术法神通叠 1 层天枢（上限 10 层，每层 +5% 技能增幅），星枢罗盘流光增威！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var r = 24 * sK * ease.outBack(clamp(t / 0.14));
      drawBaguaArray(p, u.x, u.y, r, r, t * 5, C[2], C[3], fk, 7);
      for (var i = 0; i < 7; i++) {
        var a = t * 5 + (i * TAU) / 7;
        sparkle(p, u.x + Math.cos(a) * r, u.y + Math.sin(a) * r, 4.5 * sK * fk, WHITE, C[3], fk);
      }
    },
    persistFront: function (p, t, anc, C) {
      var r = Math.max(anc.w, anc.h) * 0.56;
      drawBaguaArray(p, anc.x, anc.y, r, r * 0.88, t * 1.8, C[2], C[3], 0.68, 7);
      sparkle(p, anc.x + Math.cos(t * 3) * r, anc.y + Math.sin(t * 3) * r * 0.88, 4, WHITE, C[3], 0.92);
    },
  });

  // 26. 雷劫引导态（修正真源！天品雷劫 10 跳引导自身状态 · 顶悬墨紫劫云闪电）
  registerBuff({
    id: 'buff.leijie', name: 'Buff·雷劫(引导)', label: '雷劫引导', glyph: '劫',
    sub: '天品引导态 · 10跳九天劫雷持续轰落', accent: '#a855f7', skin: 'void', target: 'self', kind: 'buff',
    pal: ['#17062e', '#6b21a8', '#a855f7', '#5eead4', '#ffffff'],
    desc: '九天劫雷引导状态：施法者顶悬翻涌暗紫雷云，连续 10 跳向敌我全场随机引落九天劫雷！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var cy = u.headY - 14 * sK;
      p.disc(u.x, cy, 11 * sK, C[0], fk * 0.9);
      p.disc(u.x - 10 * sK, cy + 2, 8 * sK, C[1], fk * 0.85);
      p.disc(u.x + 10 * sK, cy + 2, 8 * sK, C[1], fk * 0.85);
      var R = new Rng(202 + Math.floor(t * 24));
      strokeBolt(p, zigzag(R, u.x, cy + 4, u.x + R.range(-12, 12), u.footY - 4, 0.3, 0.42), 2.2 * fk * sK, C, fk);
    },
    persistFront: function (p, t, anc, C) {
      var cy = anc.headY - 11;
      p.disc(anc.x, cy, 7, C[1], 0.88);
      p.line(anc.x - 4, cy + 4, anc.x + 2, cy + 12, C[3], 0.9);
      p.line(anc.x + 2, cy + 12, anc.x - 2, cy + 18, WHITE, 0.85);
    },
  });

  // ==================== 二、自身代价与敌方负面 Debuff ====================

  // 27 & 28. 双极·物攻压制(阴) & 双极·术攻压制(阳)（修正真源：挂施法者自身！）
  function registerSuppression(isYang) {
    registerBuff({
      id: isYang ? 'buff.shuangji-yang-suppression' : 'buff.shuangji-yin-suppression',
      name: isYang ? '状态·双极术攻压制' : '状态·双极物攻压制',
      label: isYang ? '术攻压制' : '物攻压制',
      glyph: isYang ? '抑' : '封',
      sub: isYang ? '双极·阳代价 · 自身术攻归零' : '双极·阴代价 · 自身物攻归零',
      accent: isYang ? '#f59e0b' : '#38bdf8',
      skin: isYang ? 'gold' : 'ice',
      target: 'self',
      kind: 'debuff',
      pal: isYang ? ['#451a03', '#b45309', '#f59e0b', '#fde68a', '#ffffff'] : ['#082f49', '#0369a1', '#38bdf8', '#bae6fd', '#ffffff'],
      tags: ['双极自身配套代价', isYang ? '金链封印法印' : '蓝链锁断金剑', '60秒换波可携'],
      desc: isYang
        ? '双极转换·阳配套压制（挂自身）：化法作力期间，炽金像素锁链交叉封死自身术法法印，术攻彻底归零！'
        : '双极转换·阴配套压制（挂自身）：转力为法期间，幽蓝像素锁链交叉锁断自身长剑锋芒，物攻彻底归零！',
      burstFront: function (p, t, k, fk, u, C, sK) {
        var BCOL = FX.hex('#38bdf8');
        if (isYang) drawBaguaArray(p, u.x, u.y, 17 * sK, 17 * sK, t * 2, BCOL, WHITE, fk * 0.75, 6);
        else drawPixelSword(p, u.x, u.y, 28 * sK, -0.78, fit(['#422006', '#b45309', '#f59e0b', '#fde047', '#ffffff'], 5), fk * 0.8, 1.0);
        // 交叉像素锁链紧紧锁封
        drawPixelChain(p, u.x - 18 * sK, u.y - 14 * sK, u.x + 18 * sK, u.y + 14 * sK, 2, C, fk, 4.8 * sK);
        drawPixelChain(p, u.x + 18 * sK, u.y - 14 * sK, u.x - 18 * sK, u.y + 14 * sK, -2, C, fk, 4.8 * sK);
      },
      persistFront: function (p, t, anc, C) {
        drawPixelChain(p, anc.x - anc.w * 0.48, anc.y - 6, anc.x + anc.w * 0.48, anc.y + 6, 2, C, 0.78, 4.5);
      },
    });
  }
  registerSuppression(false);
  registerSuppression(true);

  // 29. 燃烧（燃魂 · 挂敌方主目标 · 4 簇橙红摇曳真火舌缠身焚烧！）
  registerBuff({
    id: 'buff.ranhun', name: 'Debuff·燃烧(燃魂)', label: '燃烧×10', glyph: '燃',
    sub: '敌方持续灼烧 · 每层每秒1点火术伤', accent: '#ff7b47', skin: 'burn', target: 'single', kind: 'debuff',
    pal: ['#2e0804', '#b91c1c', '#f97316', '#fde047', '#ffffff'],
    desc: '焚魂煮血，星火燎原：敌身缠绕四簇熊熊跳动的炽烈燃魂真火舌，每秒跳动持续火系术伤！',
    burstBack: function (p, t, k, fk, u, C, sK) {
      for (var f = -1; f <= 1; f++) drawFlame(p, u.x + f * 9 * sK, u.footY + 2, 5.5 * sK, (22 + (1 - Math.abs(f)) * 10) * sK, C, t * 22 + f * 1.8, fk, f + 2);
    },
    burstFront: function (p, t, k, fk, u, C, sK) {
      drawFlame(p, u.x, u.y + 6 * sK, 6.5 * sK, 20 * sK, C, t * 24, fk * 0.92, 5);
    },
    persistFront: function (p, t, anc, C) {
      drawFlame(p, anc.x - anc.w * 0.32, anc.footY + 1, 4.2, 16, C, t * 14, 0.88, 1);
      drawFlame(p, anc.x + anc.w * 0.32, anc.footY + 1, 4.2, 14, C, t * 14 + 2.2, 0.85, 2);
    },
  });

  // 30. 破罡（破罡符 Debuff · 敌方双抗-25.9%/减伤-15% · 裂开虚盾+猩红X裂痕）
  registerBuff({
    id: 'buff.pogang', name: 'Debuff·破罡', label: '破罡', glyph: '裂',
    sub: '敌方破甲 · 双抗-25.9%/减伤-15%', accent: '#f43f5e', skin: 'burn', target: 'single', kind: 'debuff',
    pal: ['#2e0512', '#be123c', '#f43f5e', '#fde047', '#ffffff'],
    desc: '护体罡气被震碎：敌身前虚体护盾裂成左右两半，猩红金边裂甲叉印死锁目标！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var sp = ease.outCubic(k) * 10 * sK, shCol = FX.hex('#93c5fd');
      p.poly([[u.x - sp, u.y - 11 * sK], [u.x - 10 * sK - sp, u.y - 4 * sK], [u.x - 8 * sK - sp, u.y + 6 * sK], [u.x - sp, u.y + 11 * sK]], shCol, fk * 0.85);
      p.poly([[u.x + sp, u.y - 11 * sK], [u.x + 10 * sK + sp, u.y - 4 * sK], [u.x + 8 * sK + sp, u.y + 6 * sK], [u.x + sp, u.y + 11 * sK]], shCol, fk * 0.85);
      p.beam(u.x - 14 * sK, u.y - 14 * sK, u.x + 14 * sK, u.y + 14 * sK, 2.8 * fk * sK, C[2], fk);
      p.beam(u.x + 14 * sK, u.y - 14 * sK, u.x - 14 * sK, u.y + 14 * sK, 2.8 * fk * sK, C[3], fk);
    },
    persistFront: function (p, t, anc, C) {
      var hy = anc.headY - 10;
      p.beam(anc.x - 6, hy - 6, anc.x + 6, hy + 6, 1.8, C[2], 0.92);
      p.beam(anc.x + 6, hy - 6, anc.x - 6, hy + 6, 1.8, C[3], 0.92);
    },
  });

  // 31. 山倾（坠岳 Debuff · 敌方抗性-40 · 头顶悬压倾倒玄山块 + 重压脚环）
  registerBuff({
    id: 'buff.shanqing', name: 'Debuff·山倾', label: '山倾', glyph: '倾',
    sub: '坠岳破防 · 敌方抗性-40点', accent: '#d97706', skin: 'gold', target: 'single', kind: 'debuff',
    pal: ['#291806', '#78350f', '#d97706', '#fef08a', '#ffffff'],
    desc: '玄山倾压余威：敌方头顶沉沉悬压一座倾斜裂纹玄山块，脚下重压锁环令灵罡破损！',
    burstFront: function (p, t, k, fk, u, C, sK) {
      var drop = ease.outBounce ? ease.outCubic(clamp(t / 0.14)) : clamp(t / 0.14);
      var sy = u.headY - 22 * sK + drop * 14 * sK;
      drawMountain(p, u.x, sy + 14 * sK, 26 * sK, 20 * sK, C, fk);
      p.ring(u.x, u.footY - 2, (12 + 20 * ease.outCubic(k)) * sK, 2.8 * fk, C[2], fk);
    },
    persistFront: function (p, t, anc, C) {
      drawMountain(p, anc.x, anc.headY - 3 + Math.sin(t * 3) * 1.5, 16, 12, C, 0.88);
    },
  });
})(window);
