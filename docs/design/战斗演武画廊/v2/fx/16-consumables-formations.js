/**
 * 16 · 战斗阵盘全集（S 级像素体渲染重铸版 · 9 大专属奇观阵盘 + 5 项实体阵法触发反击 = 14 项）
 * 严格对照 config/game-data/items/materials.json 与 actions/formations.json 真实机制与文案逐阵定制：
 *   9 阵盘（每阵均有独一无二的实体奇观与常驻物）：
 *     聚灵(灵泉漩涡) · 天雷(四角雷桩电网) · 迷踪(青雾幻影) · 血煞(血池血棘) · 金刚(莲台金钟罩)
 *     庚金(6柄实体悬剑公转) · 破军(北斗七杀星图) · 焚天(7簇离火真火舌环) · 镇岳(6块刻面巨岩公转)
 *   5 触发反击：天雷双叉劈落 · 血煞破地血刺+血玉虹吸 · 庚金三实体飞剑齐射 · 焚天全阵离火炎瀑火海 · 镇岳玄盾裂谷岩刺反震
 */
(function (global) {
  'use strict';
  var FX = global.DaoHuaPixelFX;
  var Particles = FX.Particles, Lights = FX.Lights, P = FX.P, PF = FX.PF, Rng = FX.Rng;
  var fit = FX.fit, band = FX.band, flare = FX.flare, sparkle = FX.sparkle;
  var zigzag = FX.zigzag, strokeBolt = FX.strokeBolt, crackleBolt = FX.crackleBolt, scorchFloor = FX.scorchFloor;
  var drawBaguaArray = FX.drawBaguaArray, drawPixelLotus = FX.drawPixelLotus;
  var drawFlame = FX.drawFlame, drawPixelSword = FX.drawPixelSword;
  var clamp = FX.clamp, smooth = FX.smooth, ease = FX.ease, TAU = FX.TAU, WHITE = FX.WHITE;

  // =========================================================================
  // 阵盘专属实体像素原语（血棘尖锥、刻面悬浮巨岩、北斗七杀星图、金钟穹壁）
  // =========================================================================

  /** 像素实体「刻面尖刺/血棘/岩刺」（带明暗双斜面与亮棱） */
  function drawFacetSpike(p, bx, by, w, h, tilt, pal, alpha) {
    if (alpha <= 0.02 || h < 3) return;
    var tipX = bx + tilt * h, tipY = by - h;
    var hw = w * 0.5;
    p.poly([[bx - hw, by], [tipX, tipY], [bx, by + 1]], pal[1], alpha * 0.94);
    p.poly([[bx, by + 1], [tipX, tipY], [bx + hw, by]], pal[2], alpha * 0.96);
    p.line(bx, by, tipX, tipY, pal[pal.length - 1], alpha * 0.9);
  }

  /** 像素实体「刻面悬浮玄岩块」（用于镇岳玄阵公转巨岩） */
  function drawFloatingRock(p, cx, cy, r, pal, alpha) {
    if (alpha <= 0.02 || r < 2) return;
    p.poly([
      [cx - r, cy + r * 0.15],
      [cx - r * 0.55, cy - r * 0.85],
      [cx + r * 0.45, cy - r * 0.72],
      [cx + r, cy + r * 0.05],
      [cx + r * 0.35, cy + r * 0.88],
      [cx - r * 0.6, cy + r * 0.78],
    ], pal[1], alpha);
    p.poly([
      [cx - r * 0.55, cy - r * 0.85],
      [cx + r * 0.45, cy - r * 0.72],
      [cx + r * 0.1, cy + r * 0.12],
      [cx - r, cy + r * 0.15],
    ], pal[2], alpha);
    p.line(cx - r * 0.55, cy - r * 0.85, cx + r * 0.45, cy - r * 0.72, pal[3], alpha);
    p.dot(cx - r * 0.15, cy - r * 0.35, WHITE, alpha * 0.8);
  }

  /** 像素「北斗七杀星斗连线图」（用于破军杀阵） */
  function drawBigDipper(p, cx, cy, rx, ry, rot, pal, alpha, pulse) {
    if (alpha <= 0.02) return;
    // 北斗七星归一化相对坐标
    var raw = [[-0.95, 0.25], [-0.55, 0.05], [-0.22, -0.05], [0.12, -0.15], [0.18, 0.35], [0.72, 0.42], [0.85, -0.18]];
    var cs = Math.cos(rot), sn = Math.sin(rot);
    var pts = [];
    for (var i = 0; i < raw.length; i++) {
      var x = raw[i][0] * cs - raw[i][1] * sn * 0.5;
      var y = raw[i][0] * sn * 0.5 + raw[i][1] * cs;
      pts.push([cx + x * rx, cy + y * ry]);
    }
    var links = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]];
    for (var l = 0; l < links.length; l++) {
      var a = pts[links[l][0]], b = pts[links[l][1]];
      p.beam(a[0], a[1], b[0], b[1], 1.6, pal[2], alpha * 0.88);
    }
    for (var k = 0; k < pts.length; k++) {
      sparkle(p, pts[k][0], pts[k][1], (3.4 + (k === 6 ? 1.8 : 0)) * (0.85 + 0.15 * pulse), WHITE, pal[3], alpha);
    }
  }

  /** 通用阵盘注册构建器：保留各自完全独立的 drawBurst/drawPersist 奇观回调 */
  function registerFormation(cfg) {
    FX.register({
      id: cfg.id,
      category: 'formation',
      persistentScope: 'formation',
      name: cfg.name,
      subtitle: cfg.sub,
      element: cfg.element || 'none',
      elementLabel: cfg.elem,
      targetMode: 'allAllies',
      glyph: cfg.glyph,
      accent: cfg.accent,
      tags: cfg.tags,
      desc: cfg.desc,
      duration: 0.58,
      create: function (env) {
        var C = fit(cfg.pal, 5), R = new Rng(env.seed), o = env.origin;
        var allT = env.targets.length ? env.targets : [o], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
        var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
        var lights = new Lights(), t = 0, sent = false;
        return {
          duration: 0.58,
          countParticles: function () { return ps.list.length; },
          update: function (dt) {
            t += dt;
            if (!sent && t >= 0.08) {
              sent = true;
              env.hit({ casterAction: 'cast', casterId: o.id, shake: 0.16, amp: 3.6, targetIds: allT.map(function (u) { return u.id; }), skin: cfg.skin || 'gold', badge: '布阵·' + cfg.elem });
              lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.25, C[2], 0.55, 0.3);
              for (var i = 0; i < 66; i++) {
                var a = R.range(0, TAU), rx = Math.max(30, tb.halfW + 14), ry = Math.max(12, tb.halfH * 0.55);
                ps.spawn(i % 2 ? P.STAR : P.MOTE, tb.cx + Math.cos(a) * rx, tb.footY - R.range(0, 18) + Math.sin(a) * ry * 0.2, R.range(-24, 24), -R.range(50, 155) * sK, R.range(0.22, 0.42), R.pick([WHITE, C[3], C[2]]), R.range(0.9, 2.1));
              }
            }
            ps.update(dt); lights.update(dt);
          },
          drawBack: function (p) {
            var u = ease.outExpo(clamp(t / 0.2)), fk = 1 - smooth(0.38, 0.58, t);
            var rx = Math.max(42 * sK, tb.halfW + 24 * sK) * u;
            var ry = Math.min(tb.halfH * 0.88, Math.max(16 * sK, rx * 0.34)) * u;
            cfg.drawBack(p, t, fk, u, tb, allT, rx, ry, C, sK);
            ps.draw(p, 'back');
          },
          draw: function (p) {
            var u = ease.outExpo(clamp(t / 0.2)), fk = 1 - smooth(0.38, 0.58, t);
            var rx = Math.max(42 * sK, tb.halfW + 24 * sK) * u;
            var ry = Math.min(tb.halfH * 0.88, Math.max(16 * sK, rx * 0.34)) * u;
            cfg.drawFront(p, t, fk, u, tb, allT, rx, ry, C, sK);
            ps.draw(p, 'front'); lights.draw(p);
          },
        };
      },
      createPersistent: function (env) {
        var C = fit(cfg.pal, 5);
        return {
          countParticles: function () { return 8; },
          drawBack: function (p, t, anc) {
            var rx = Math.max(36, anc.halfW + 18), ry = Math.min(anc.halfH * 0.86, Math.max(14, rx * 0.32));
            cfg.persistBack(p, t, anc, rx, ry, C);
          },
          draw: function (p, t, anc) {
            var rx = Math.max(36, anc.halfW + 18), ry = Math.min(anc.halfH * 0.86, Math.max(14, rx * 0.32));
            cfg.persistFront(p, t, anc, rx, ry, C);
          },
        };
      },
    });
  }

  // 1. 聚灵阵盘（灵泉漩涡四臂聚流 + 升腾晶莹灵泡）
  registerFormation({
    id: 'item.juling-formation-disk', name: '聚灵阵盘', glyph: '聚', sub: '一阶阵盘 · 灵泉漩涡全队回蓝+30%',
    elem: '聚灵阵', accent: '#38bdf8', skin: 'ice', pal: ['#082f49', '#0284c7', '#38bdf8', '#bae6fd', '#ffffff'],
    tags: ['四臂灵泉大漩涡', '升腾晶莹灵气珠', '全队回蓝+30%'],
    desc: '阵盘方寸聚灵潮：地面荡开碧蓝聚灵泉眼与四臂螺旋灵潮漩涡，绵绵汇聚方圆灵机滋养全队！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 4, C[2], C[3], fk * 0.85, 8);
      for (var arm = 0; arm < 4; arm++) {
        var prev = null;
        for (var s = 0; s <= 10; s++) {
          var q = s / 10, a = t * 7 + (arm * TAU) / 4 + q * 2.2;
          var r = rx * (1 - q * 0.78), px = tb.cx + Math.cos(a) * r, py = tb.footY - 4 + Math.sin(a) * ry * (1 - q * 0.78);
          if (prev) p.beam(prev[0], prev[1], px, py, (2.6 * (1 - q) + 0.8) * fk * sK, s > 6 ? WHITE : C[2], fk * 0.9);
          prev = [px, py];
        }
      }
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      for (var i = 0; i < 10; i++) {
        var a = t * 6 + (i * TAU) / 10;
        var px = tb.cx + Math.cos(a) * rx * 0.75, py = tb.footY - 6 - ((t * 90 + i * 11) % 44) * sK;
        p.circle(px, py, (2.2 + (i % 2)) * sK, C[3], fk * 0.88);
        p.dot(px - 0.7, py - 0.7, WHITE, fk);
      }
      if (t < 0.25) flare(p, tb.cx, tb.footY - 4, 24 * sK * (1 - t / 0.25), 1 - t / 0.25, C);
    },
    persistBack: function (p, t, anc, rx, ry, C) {
      drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.1, C[1], C[2], 0.72, 8);
      band(p, anc.x, anc.footY - 4, rx * 0.65, ry / Math.max(1, rx), 2.0, 0.7, C, function (g) { return Math.sin(g) < 0; });
    },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 6; i++) {
        var a = t * 2.2 + (i * TAU) / 6;
        var py = anc.footY - 4 - ((t * 24 + i * 9) % 34);
        p.circle(anc.x + Math.cos(a) * rx * 0.72, py, 1.8, C[3], 0.85);
      }
    },
  });

  // 2. 天雷阵盘（阵周四角竖起玄铁引雷阵桩 + 桩间噼啪高压银紫电弧网）
  registerFormation({
    id: 'item.tianlei-formation-disk', name: '天雷阵盘', glyph: '雷', sub: '一阶阵盘 · 四角雷桩电网落雷',
    elem: '天雷阵', accent: '#a78bfa', skin: 'lightning', pal: ['#1e1b4b', '#6d28d9', '#a78bfa', '#5eead4', '#ffffff'],
    tags: ['四角玄铁引雷阵桩', '桩间跳跃紫青电网', '敌伤20%引真雷'],
    desc: '雷殛隐阵方寸间：我方阵周竖起四根玄铁引雷阵桩，桩顶银紫电弧彼此串联成电网，静候引动九霄真雷！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 5, C[2], C[3], fk * 0.85, 8);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      var pts = [];
      for (var i = 0; i < 4; i++) {
        var a = (i * TAU) / 4 + 0.55;
        var px = tb.cx + Math.cos(a) * rx * 0.88, py = tb.footY - 4 + Math.sin(a) * ry * 0.75;
        var h = 26 * sK * u;
        p.beam(px, py, px, py - h, 2.8 * sK, C[1], fk);
        p.disc(px, py - h, 3.2 * sK, i % 2 ? C[3] : WHITE, fk);
        pts.push([px, py - h]);
      }
      // 四桩顶之间拉扯跳动锯齿电弧网
      var tick = Math.floor(t * 28);
      for (var k = 0; k < 4; k++) {
        var a0 = pts[k], a1 = pts[(k + 1) % 4];
        var mx = (a0[0] + a1[0]) * 0.5 + Math.sin(tick * 3 + k) * 5;
        var my = (a0[1] + a1[1]) * 0.5 + Math.cos(tick * 4 + k) * 5;
        p.line(a0[0], a0[1], mx, my, C[3], fk);
        p.line(mx, my, a1[0], a1[1], WHITE, fk);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.2, C[1], C[2], 0.7, 8); },
    persistFront: function (p, t, anc, rx, ry, C) {
      var pts = [], tick = Math.floor(t * 10);
      for (var i = 0; i < 4; i++) {
        var a = (i * TAU) / 4 + 0.55;
        var px = anc.x + Math.cos(a) * rx * 0.85, py = anc.footY - 4 + Math.sin(a) * ry * 0.7;
        p.beam(px, py, px, py - 18, 2.0, C[1], 0.85);
        p.disc(px, py - 18, 2.2, C[3], 0.95);
        pts.push([px, py - 18]);
      }
      var k = tick & 3, a0 = pts[k], a1 = pts[(k + 1) % 4];
      p.line(a0[0], a0[1], (a0[0] + a1[0]) * 0.5, (a0[1] + a1[1]) * 0.5 - 4, WHITE, 0.88);
      p.line((a0[0] + a1[0]) * 0.5, (a0[1] + a1[1]) * 0.5 - 4, a1[0], a1[1], C[3], 0.88);
    },
  });

  // 3. 迷踪阵盘（翻滚青靛幻烟迷雾云团 + 漂移虚幻阵雾残影）
  registerFormation({
    id: 'item.mizong-formation-disk', name: '迷踪阵盘', glyph: '迷', sub: '一阶阵盘 · 青烟迷雾全队闪避+30%',
    elem: '迷踪阵', accent: '#2dd4bf', skin: 'void', pal: ['#042f2e', '#0f766e', '#2dd4bf', '#ccfbf1', '#ffffff'],
    tags: ['翻滚青靛迷踪云雾', '六芒幻境符印', '全队闪避+30%'],
    desc: '幻烟缥缈影难寻：阵地弥漫层叠翻卷的青靛迷踪幻烟与浮游虚影，极大迷惑敌方视线提高全队闪避！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, -t * 3.5, C[2], C[3], fk * 0.82, 6);
      // 层叠翻卷的青靛迷雾团
      for (var i = 0; i < 8; i++) {
        var a = t * 2.4 + (i * TAU) / 8;
        var mx = tb.cx + Math.cos(a) * rx * 0.72, my = tb.cy + Math.sin(a) * tb.halfH * 0.7;
        p.disc(mx, my, (13 + (i % 3) * 4) * sK, i % 2 ? C[1] : C[2], fk * 0.42);
      }
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      for (var i = 0; i < allT.length; i++) {
        var h = allT[i], off = 14 * sK * Math.sin(t * 14 + i);
        p.disc(h.x + off, h.y - 6 * sK, 5 * sK, C[3], fk * 0.45);
        p.line(h.x + off - 9 * sK, h.y, h.x + off + 9 * sK, h.y, WHITE, fk * 0.7);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) {
      drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, -t * 1.1, C[1], C[2], 0.65, 6);
      for (var i = 0; i < 5; i++) {
        var a = t * 1.3 + (i * TAU) / 5;
        p.disc(anc.x + Math.cos(a) * rx * 0.7, anc.footY - 8 + Math.sin(a) * ry * 0.6, 10, C[1], 0.36);
      }
    },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 4; i++) {
        var a = -t * 2.1 + (i * TAU) / 4;
        p.circle(anc.x + Math.cos(a) * rx * 0.8, anc.footY - 12 - Math.abs(Math.sin(t + i)) * 18, 1.8, C[3], 0.75);
      }
    },
  });

  // 4. 血煞阵盘（猩红沸腾血池六芒阵 + 阵沿破地竖起 6 根暗红血刺尖锥）
  registerFormation({
    id: 'item.xuesha-formation-disk', name: '血煞阵盘', glyph: '煞', sub: '一阶阵盘 · 血池血棘噬生机',
    elem: '血煞阵', accent: '#ef4444', skin: 'burn', pal: ['#2e050a', '#991b1b', '#ef4444', '#fca5a5', '#ffffff'],
    tags: ['沸腾猩红炼魔血池', '六根破地血棘尖锥', '触发100%吸血反哺'],
    desc: '煞气滔滔噬生机：地面渗出翻涌血池，阵沿骤然破土刺出六根猩红血煞尖锥，随时反噬敌血滋养己身！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      // 暗红血池底纹 + 六芒血阵
      p.disc(tb.cx, tb.footY - 4, rx * 0.78, C[0], fk * 0.58);
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 4.5, C[2], C[3], fk * 0.9, 6);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      // 阵周破地刺出的 6 根立体刻面猩红血棘尖锥！
      for (var i = 0; i < 6; i++) {
        var a = (i * TAU) / 6 + 0.35;
        var sx = tb.cx + Math.cos(a) * rx * 0.85, sy = tb.footY - 2 + Math.sin(a) * ry * 0.78;
        drawFacetSpike(p, sx, sy, 8 * sK, (18 + (i % 2) * 7) * sK * u, Math.cos(a) * 0.25, C, fk);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.1, C[1], C[2], 0.75, 6); },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 6; i++) {
        var a = (i * TAU) / 6 + 0.35;
        drawFacetSpike(p, anc.x + Math.cos(a) * rx * 0.85, anc.footY - 2 + Math.sin(a) * ry * 0.75, 5.5, 11 + Math.sin(t * 4 + i) * 2, Math.cos(a) * 0.2, C, 0.85);
      }
    },
  });

  // 5. 金刚阵盘（赤铜佛光莲花宝台 + 半透明鎏金金刚金钟罩穹壁）
  registerFormation({
    id: 'item.jingang-formation-disk', name: '金刚阵盘', glyph: '刚', sub: '二阶阵盘 · 莲台金钟罩护全队',
    elem: '金刚阵', accent: '#f59e0b', skin: 'shield', pal: ['#451a03', '#b45309', '#f59e0b', '#fef08a', '#ffffff'],
    tags: ['赤铜鎏金莲花宝台', '半透明金刚金钟穹壁', '双抗+25%/减伤+13%'],
    desc: '赤铜铸阵如铜墙：全队脚下绽放赤铜金刚八瓣莲台，四周升起坚不可摧的鎏金半球佛光金钟罩！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 3.2, C[2], C[3], fk * 0.9, 8);
      drawPixelLotus(p, tb.cx, tb.footY - 4, rx * 0.85, ry * 0.92, 8, t * 1.5, C, fk * 0.9, u);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      // 笼罩全队的半球赤铜金钟穹顶弧线（多条经线+拱顶金箍）
      var domeH = Math.max(44 * sK, tb.halfH * 1.45) * u;
      var segs = 18, prev = null;
      for (var s = 0; s <= segs; s++) {
        var a = Math.PI + (s / segs) * Math.PI;
        var dx = tb.cx + Math.cos(a) * rx * 0.95, dy = tb.footY - 4 + Math.sin(a) * domeH;
        if (prev) p.beam(prev[0], prev[1], dx, dy, 2.8 * fk * sK, s % 3 === 0 ? WHITE : C[3], fk * 0.88);
        prev = [dx, dy];
      }
      // 钟顶宝珠与竖向金刚柱纹
      p.disc(tb.cx, tb.footY - 4 - domeH, 4 * sK * u, WHITE, fk);
      for (var k = -1; k <= 1; k++) {
        p.line(tb.cx + k * rx * 0.45, tb.footY - 4, tb.cx + k * rx * 0.22, tb.footY - 4 - domeH * 0.86, C[2], fk * 0.65);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) {
      drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 0.8, C[1], C[2], 0.72, 8);
      drawPixelLotus(p, anc.x, anc.footY - 4, rx * 0.72, ry * 0.8, 8, t * 0.6, C, 0.68, 1);
    },
    persistFront: function (p, t, anc, rx, ry, C) {
      var domeH = Math.max(36, anc.halfH * 1.3), prev = null;
      for (var s = 0; s <= 14; s++) {
        var a = Math.PI + (s / 14) * Math.PI;
        var dx = anc.x + Math.cos(a) * rx * 0.92, dy = anc.footY - 4 + Math.sin(a) * domeH;
        if (prev) p.line(prev[0], prev[1], dx, dy, s % 2 ? C[3] : C[2], 0.46 + 0.14 * Math.sin(t * 3));
        prev = [dx, dy];
      }
    },
  });

  // 6. 庚金剑阵盘（阵周 6 柄实体白金庚金飞剑悬空公转剑鸣！）
  registerFormation({
    id: 'item.gengjin-formation-disk', name: '庚金剑阵盘', glyph: '剑', sub: '二阶阵盘 · 六柄实体悬剑公转',
    elem: '庚金剑阵', accent: '#e2e8f0', skin: 'gold', pal: ['#1e293b', '#64748b', '#e2e8f0', '#fde047', '#ffffff'],
    tags: ['六柄实体庚金悬剑', '白金剑台公转常驻', '每5s斩高威胁敌'],
    desc: '剑匣悬阵斩锋芒：白金八卦剑台展开，六柄带剑格血槽的实体庚金飞剑破空悬立环阵公转，剑鸣不绝！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 6, C[2], C[3], fk * 0.92, 8);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      // 6 柄实体像素白金飞剑剑尖朝外环绕阵周疾速公转！
      for (var i = 0; i < 6; i++) {
        var a = t * 5.2 + (i * TAU) / 6;
        var sx = tb.cx + Math.cos(a) * rx * 0.88;
        var sy = tb.cy + Math.sin(a) * Math.max(24 * sK, tb.halfH * 0.82);
        var swordAng = a + Math.PI * 0.5;
        drawPixelSword(p, sx, sy, 26 * sK * u, swordAng, C, fk, 1.05);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.4, C[1], C[3], 0.74, 8); },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 6; i++) {
        var a = t * 2.2 + (i * TAU) / 6;
        var sx = anc.x + Math.cos(a) * rx * 0.88;
        var sy = anc.y + Math.sin(a) * Math.max(20, anc.halfH * 0.72);
        drawPixelSword(p, sx, sy, 18, a + Math.PI * 0.5, C, 0.92, 0.9);
      }
    },
  });

  // 7. 破军杀阵盘（赤金七杀北斗连线星阵 + 阵眼血金战锋虚影）
  registerFormation({
    id: 'item.pojun-formation-disk', name: '破军杀阵盘', glyph: '杀', sub: '三阶阵盘 · 北斗七杀星图全队狂增',
    elem: '破军杀阵', accent: '#fb7185', skin: 'burn', pal: ['#3b0714', '#be123c', '#f43f5e', '#fde047', '#ffffff'],
    tags: ['真实北斗七杀星图', '赤金杀星冲天连线', '全队增伤/暴伤/行速'],
    desc: '杀星临阵锐无双：整片阵地映现炽亮血金北斗七杀星斗连线大阵，激发全队无匹杀气、暴伤与行速！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 5.5, C[2], C[3], fk * 0.88, 7);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBigDipper(p, tb.cx, tb.cy, Math.max(36 * sK, tb.halfW + 18 * sK) * u, Math.max(24 * sK, tb.halfH * 0.85) * u, t * 1.4, C, fk, Math.sin(t * 20));
      // 阵眼直插云霄的血金七杀虚刃
      drawPixelSword(p, tb.cx, tb.cy - 10 * sK, 38 * sK * u, -Math.PI * 0.5, C, fk * 0.82, 1.2);
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.3, C[1], C[2], 0.72, 7); },
    persistFront: function (p, t, anc, rx, ry, C) {
      drawBigDipper(p, anc.x, anc.y, rx * 0.86, Math.max(20, anc.halfH * 0.75), t * 0.45, C, 0.88, Math.sin(t * 6));
    },
  });

  // 8. 焚天炎阵盘（阵周 7 簇真实摇曳离火真火舌大环 + 熔岩火眼）
  registerFormation({
    id: 'item.fentian-formation-disk', name: '焚天炎阵盘', glyph: '焚', sub: '三阶阵盘 · 离火火海大环焚八荒',
    elem: '焚天炎阵', accent: '#ff5722', skin: 'burn', pal: ['#2c0804', '#b91c1c', '#f97316', '#fde047', '#ffffff'],
    tags: ['七簇摇曳离火真火舌', '熔岩焦土八卦眼', '每5s离火倾穹全敌'],
    desc: '离火倾穹焚八荒：炽红熔岩焦土阵盘熊熊点燃，阵周窜起七簇汹涌摇曳的离火真火舌大环！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      scorchFloor(p, tb.cx, tb.footY - 4, rx * 0.85, fk, fk * 0.9, 6);
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 5, C[2], C[3], fk * 0.9, 8);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      for (var i = 0; i < 7; i++) {
        var a = t * 1.4 + (i * TAU) / 7;
        var fx = tb.cx + Math.cos(a) * rx * 0.86, fy = tb.footY - 2 + Math.sin(a) * ry * 0.78;
        drawFlame(p, fx, fy, 6.2 * sK, (22 + (i % 2) * 8) * sK * u, C, t * 20 + i * 1.5, fk * 0.95, i + 1);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 1.2, C[1], C[2], 0.76, 8); },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 6; i++) {
        var a = t * 0.7 + (i * TAU) / 6;
        drawFlame(p, anc.x + Math.cos(a) * rx * 0.86, anc.footY - 2 + Math.sin(a) * ry * 0.72, 4.5, 14, C, t * 13 + i * 1.8, 0.86, i + 1);
      }
    },
  });

  // 9. 镇岳玄阵盘（阵周 6 块真实刻面玄黄巨岩悬空沉稳公转 + 镇岳山峰印）
  registerFormation({
    id: 'item.zhenyue-formation-disk', name: '镇岳玄阵盘', glyph: '岳', sub: '三阶阵盘 · 六块悬空玄岩环阵公转',
    elem: '镇岳玄阵', accent: '#d97706', skin: 'shield', pal: ['#291806', '#92400e', '#d97706', '#fef3c7', '#ffffff'],
    tags: ['六块刻面玄岩公转', '镇岳玄黄山峰印', '定期获盾+双抗反震'],
    desc: '玄山镇守返千锋：玄黄镇岳大阵轰鸣开启，六块带熔金石脉的刻面巨岩破土浮空环阵沉稳护航！',
    drawBack: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      drawBaguaArray(p, tb.cx, tb.footY - 4, rx, ry, t * 2.5, C[2], C[3], fk * 0.9, 8);
      // 阵心虚影三峰玄山
      drawFacetSpike(p, tb.cx - 12 * sK, tb.footY - 4, 16 * sK, 22 * sK * u, 0, C, fk * 0.72);
      drawFacetSpike(p, tb.cx + 12 * sK, tb.footY - 4, 16 * sK, 20 * sK * u, 0, C, fk * 0.72);
      drawFacetSpike(p, tb.cx, tb.footY - 4, 20 * sK, 32 * sK * u, 0, C, fk * 0.85);
    },
    drawFront: function (p, t, fk, u, tb, allT, rx, ry, C, sK) {
      for (var i = 0; i < 6; i++) {
        var a = t * 3.4 + (i * TAU) / 6;
        var gx = tb.cx + Math.cos(a) * rx * 0.88;
        var gy = tb.cy + Math.sin(a) * Math.max(18 * sK, tb.halfH * 0.65);
        drawFloatingRock(p, gx, gy, (6.5 + (i % 2) * 2) * sK * u, C, fk);
      }
    },
    persistBack: function (p, t, anc, rx, ry, C) { drawBaguaArray(p, anc.x, anc.footY - 4, rx, ry, t * 0.8, C[1], C[2], 0.76, 8); },
    persistFront: function (p, t, anc, rx, ry, C) {
      for (var i = 0; i < 5; i++) {
        var a = t * 1.4 + (i * TAU) / 5;
        drawFloatingRock(p, anc.x + Math.cos(a) * rx * 0.86, anc.y + Math.sin(a) * Math.max(16, anc.halfH * 0.62), 5.2, C, 0.9);
      }
    },
  });

  // =========================================================================
  // 10~14. 5 项阵盘专属触发反击特效（全部 S 级实体体渲染！）
  // =========================================================================

  // 10. 天雷阵·触发雷击（阵眼脉冲导雷 + 双叉银紫粗天雷柱 + 焦坑）
  FX.register({
    id: 'item.tianlei-formation-disk.proc',
    category: 'formation',
    name: '天雷阵·触发反击',
    subtitle: '阵法触发 · 阵眼脉冲双叉真雷',
    element: 'wood',
    elementLabel: '阵雷触发',
    targetMode: 'single',
    glyph: '殛',
    accent: '#c084fc',
    tags: ['阵眼雷盘脉冲', '双叉银紫粗天雷', '焦土电花四溅'],
    desc: '敌方受击触发天雷阵：我方雷阵骤亮导通穹顶，自云隙劈落双叉银紫真雷反击主目标！',
    duration: 0.54,
    create: function (env) {
      var C = fit(['#170638', '#6d28d9', '#a78bfa', '#5eead4', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var topY = Math.max(6, u.headY - 72 * sK);
      var b1 = zigzag(R, u.x, topY, u.x, u.footY, 0.2, 0.36);
      var b2 = zigzag(R, u.x - 10 * sK, topY + 12, u.x + 12 * sK, u.footY - 4, 0.3, 0.44);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.54,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.08) {
            sent = true;
            env.hit({ stop: 0.026, shake: 0.16, amp: 4.2, targetIds: [u.id], skin: 'lightning', damage: Math.round(250 + R.range(-15, 25)), badge: '天雷阵触发' });
            lights.add(u.x, u.y, 70 * sK, C[2], 0.9, 0.24);
            for (var i = 0; i < 60; i++) {
              var a = R.range(0, TAU), sp = R.range(95, 320) * sK;
              ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t < 0.28) drawBaguaArray(p, o.x, o.footY, 28 * sK, 7.5 * sK, t * 9, C[2], WHITE, 1 - t / 0.28, 8);
          if (t >= 0.08) scorchFloor(p, u.x, u.footY, 30 * sK, 1 - clamp((t - 0.08) / 0.44), 1 - clamp((t - 0.08) / 0.44), 5);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.08 && t < 0.48) {
            var age = t - 0.08, fk = 1 - age / 0.4;
            if (age < 0.12) p.beam(u.x, topY, u.x, u.footY, 11 * (1 - age / 0.12) * sK, function (uu, vv) { return vv < 0.48 ? WHITE : C[2]; }, 1 - age / 0.12);
            strokeBolt(p, b1, 3.6 * fk * sK, C, fk);
            crackleBolt(p, b2, fk * 0.85, C, 0.36);
            band(p, u.x, u.footY, (8 + 32 * ease.outCubic(age / 0.4)) * sK, 0.22, 4.0 * fk, fk, C, null, age < 0.06);
            if (age < 0.14) flare(p, u.x, u.y, 30 * sK * (1 - age / 0.14), 1 - age / 0.14, C);
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // 11. 血煞阵·触发吸血虹吸（敌脚破土 3 根立体血棘尖刺 + 双血玉光龙回流绽莲）
  FX.register({
    id: 'item.xuesha-formation-disk.proc',
    category: 'formation',
    name: '血煞阵·吸血虹吸',
    subtitle: '阵法触发 · 破土血棘双龙虹吸',
    element: 'none',
    elementLabel: '血煞吸血',
    targetMode: 'single',
    glyph: '吸',
    accent: '#dc2626',
    tags: ['三根破土立体血棘', '双血玉精魄倒卷回流', '100%吸血反哺'],
    desc: '血煞阵触发：敌方脚下骤然破土刺出三根立体猩红血棘贯穿身躯，抽出两条血玉光龙倒卷虹吸回流施法者！',
    duration: 0.56,
    create: function (env) {
      var C = fit(['#2e050a', '#991b1b', '#ef4444', '#fca5a5', '#ffffff'], 5);
      var H = fit(['#052e16', '#16a34a', '#4ade80', '#fca5a5', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, C[3], C[2], C[1]] });
      var t = 0, hitE = false, healA = false;
      function arcPt(q, strand) {
        var mx = (u.x + o.x) * 0.5, my = (u.y + o.y) * 0.5 + (strand === 0 ? -32 : 28) * sK;
        var iq = 1 - q;
        return [iq * iq * u.x + 2 * iq * q * mx + q * q * o.x, iq * iq * u.y + 2 * iq * q * my + q * q * o.y];
      }
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hitE && t >= 0.06) {
            hitE = true;
            env.hit({ targetIds: [u.id], skin: 'burn', damage: Math.round(230 + R.range(-15, 25)), badge: '血煞噬血' });
            for (var i = 0; i < 48; i++) {
              var a = R.range(0, TAU), sp = R.range(85, 270) * sK;
              ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 40, R.range(0.14, 0.32));
            }
          }
          if (!healA && t >= 0.3) {
            healA = true;
            env.hit({ targetIds: [o.id], skin: 'heal', heal: 230, badge: '血煞回生' });
            for (var j = 0; j < 30; j++) {
              ps.spawn(P.STAR, o.x + R.range(-16, 16), o.y + R.range(-16, 12), R.range(-25, 25), -R.range(35, 95), R.range(0.16, 0.28), R.pick([WHITE, H[2], C[3]]), R.range(0.9, 2.0));
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.3) {
            var fk = 1 - clamp((t - 0.3) / 0.26);
            drawPixelLotus(p, o.x, o.footY - 2, 20 * sK, 7 * sK, 6, t * 3, H, fk, ease.outBack(clamp((t - 0.3) / 0.1)));
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          // 敌方脚下破土刺出 3 根立体刻面猩红血棘尖刺！
          if (t >= 0.04 && t < 0.36) {
            var age = t - 0.04, fk = 1 - smooth(0.16, 0.32, age), thrust = ease.outBack(clamp(age / 0.09));
            drawFacetSpike(p, u.x - 10 * sK, u.footY + 2, 9 * sK, 28 * sK * thrust, -0.22, C, fk);
            drawFacetSpike(p, u.x + 10 * sK, u.footY + 2, 9 * sK, 26 * sK * thrust, 0.22, C, fk);
            drawFacetSpike(p, u.x, u.footY + 2, 12 * sK, 38 * sK * thrust, 0, C, fk);
          }
          // 双股血玉光龙自敌身倒卷虹吸回流施法者
          if (t >= 0.08 && t < 0.46) {
            var head = ease.outQuad(clamp((t - 0.08) / 0.24)), tail = smooth(0.16, 0.46, t);
            if (head > tail) {
              for (var s = 0; s < 2; s++) {
                var prev = arcPt(tail, s);
                for (var k = 1; k <= 12; k++) {
                  var q = tail + ((head - tail) * k) / 12, pt = arcPt(q, s);
                  p.beam(prev[0], prev[1], pt[0], pt[1], 3.8 * sK * Math.sin((k / 12) * Math.PI), s === 0 ? C[2] : C[3], 0.94);
                  prev = pt;
                }
                var tip = arcPt(head, s);
                p.circle(tip[0], tip[1], 4.2 * sK, C[2], 1 - tail);
                p.disc(tip[0], tip[1], 2.2 * sK, WHITE, 1 - tail);
                p.glow(tip[0], tip[1], 14 * sK, C[2], 0.55 * (1 - tail));
              }
            }
          }
          ps.draw(p, 'front');
        },
      };
    },
  });

  // 12. 庚金剑阵·悬剑齐斩（三柄带剑格血槽的实体白金飞剑弧线齐鸣贯体！）
  FX.register({
    id: 'item.gengjin-formation-disk.proc',
    category: 'formation',
    name: '庚金剑阵·悬剑斩',
    subtitle: '阵法触发 · 三柄实体飞剑齐鸣贯体',
    element: 'metal',
    elementLabel: '庚金剑芒',
    targetMode: 'single',
    glyph: '锋',
    accent: '#fef08a',
    tags: ['三柄实体庚金飞剑', '三路弧线齐鸣穿刺', '白金剑花爆裂'],
    desc: '庚金剑阵每 5 秒触发：三柄实体白金庚金飞剑自剑阵呼啸而出，分三路齐鸣暴射洞穿高威胁主目标！',
    duration: 0.56,
    create: function (env) {
      var G = fit(['#1e293b', '#64748b', '#e2e8f0', '#fde047', '#ffffff'], 5);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.1;
      var blades = [
        { sx: o.frontX - 6 * sK, sy: o.y - 24 * sK, t0: 0.02, bend: -16 * sK },
        { sx: o.frontX + 4 * sK, sy: o.y, t0: 0.06, bend: 0 },
        { sx: o.frontX - 6 * sK, sy: o.y + 24 * sK, t0: 0.1, bend: 16 * sK },
      ];
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[3], G[2]] });
      var lights = new Lights(), t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.16) {
            sent = true;
            env.hit({ stop: 0.028, shake: 0.18, amp: 4.5, targetIds: [u.id], skin: 'gold', damage: Math.round(350 + R.range(-18, 30)), crit: true, badge: '庚金三剑齐斩' });
            lights.add(u.x, u.y, 72 * sK, G[3], 0.9, 0.24);
            for (var i = 0; i < 66; i++) {
              var a = R.range(0, TAU), sp = R.range(110, 360) * sK;
              ps.spawn(P.SPARK, u.x, u.y, Math.cos(a) * sp, Math.sin(a) * sp - 45, R.range(0.14, 0.34));
            }
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) { ps.draw(p, 'back'); },
        draw: function (p) {
          for (var i = 0; i < blades.length; i++) {
            var b = blades[i], age = t - b.t0;
            if (age < 0 || age > 0.38) continue;
            var pr = ease.outExpo(clamp(age / 0.12)), fk = 1 - smooth(0.18, 0.38, age);
            var mx = (b.sx + u.x) * 0.5, my = (b.sy + u.y) * 0.5 + b.bend;
            var iq = 1 - pr;
            var cx = iq * iq * b.sx + 2 * iq * pr * mx + pr * pr * (u.x + env.dir * 16 * sK);
            var cy = iq * iq * b.sy + 2 * iq * pr * my + pr * pr * u.y;
            var qPrev = Math.max(0, pr - 0.18), iqp = 1 - qPrev;
            var px = iqp * iqp * b.sx + 2 * iqp * qPrev * mx + qPrev * qPrev * (u.x + env.dir * 16 * sK);
            var py = iqp * iqp * b.sy + 2 * iqp * qPrev * my + qPrev * qPrev * u.y;
            var ang = Math.atan2(cy - py, cx - px);
            // 剑气银金流尾 + 实体带剑格白金飞剑！
            p.beam(px, py, cx, cy, 3.2 * fk * sK, G[3], fk * 0.78);
            drawPixelSword(p, cx, cy, 32 * sK, ang, G, fk, 1.15);
          }
          if (t >= 0.16 && t < 0.34) flare(p, u.x, u.y, 34 * sK * (1 - (t - 0.16) / 0.18), 1 - (t - 0.16) / 0.18, G);
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // 13. 焚天炎阵·离火倾穹（天穹火幕倾泻全敌阵宽幅离火炎瀑 + 全敌脚下真火舌火海！）
  FX.register({
    id: 'item.fentian-formation-disk.proc',
    category: 'formation',
    name: '焚天炎阵·离火倾穹',
    subtitle: '阵法触发 · 全敌阵离火天瀑火海',
    element: 'fire',
    elementLabel: '焚天触发',
    targetMode: 'allEnemies',
    glyph: '离',
    accent: '#ff5722',
    tags: ['全阵炽红离火天幕', '全敌火球炎瀑倾泻', '满阵真火舌与焦土'],
    desc: '焚天炎阵每 5 秒触发：苍穹裂开离火天幕，向敌方全体倾泻翻滚炽焰火瀑，整片敌阵化作焦土火海！',
    duration: 0.58,
    create: function (env) {
      var F = fit(FX.PAL.explosion, 8), R = new Rng(env.seed), primary = env.primaryTarget, secs = env.secondaryTargets || [];
      var allT = env.targets.length ? env.targets : [primary], tb = env.targetBounds, sK = env.isPortrait ? 0.86 : 1.08;
      var ps = new Particles({ rng: R, ground: function () { return tb.footY; }, sparks: [WHITE, F[6], F[4], F[2]] });
      var lights = new Lights(), t = 0, hit1 = false, hit2 = false;
      return {
        duration: 0.58,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!hit1 && t >= 0.12) {
            hit1 = true;
            env.hit({ stop: 0.032, shake: 0.24, amp: 5.4, targetIds: [primary.id], skin: 'burn', damage: Math.round(370 + R.range(-20, 35)), crit: true, badge: '焚天离火' });
            lights.add(tb.cx, tb.cy, Math.max(tb.halfW, tb.halfH) * 1.45, F[3], 0.86, 0.3);
            for (var i = 0; i < 88; i++) {
              var h = allT[i % allT.length], a = R.range(0, TAU), sp = R.range(85, 300) * sK;
              ps.spawn(i % 3 === 0 ? P.FIRE : P.SPARK, h.x + R.range(-18, 18), h.footY - R.range(4, 28), Math.cos(a) * sp, Math.sin(a) * sp - 65, R.range(0.18, 0.38), 0, R.range(3, 5.6) * sK, 0, PF.SMOKES);
            }
          }
          if (!hit2 && secs.length && t >= 0.2) {
            hit2 = true;
            env.hit({ targetIds: secs.map(function (u) { return u.id; }), skin: 'burn', damage: Math.round(250 + R.range(-15, 25)), badge: '离火焚阵' });
          }
          ps.update(dt); lights.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.08) {
            var age = t - 0.08, fk = 1 - smooth(0.28, 0.5, age);
            for (var i = 0; i < allT.length; i++) {
              var h = allT[i], isP = h.id === primary.id;
              scorchFloor(p, h.x, h.footY, (isP ? 32 : 22) * sK, fk, fk, isP ? 6 : 4);
              // 每个敌人脚下燃起多簇摇曳真离火舌
              drawFlame(p, h.x, h.footY + 2, (isP ? 8 : 5.5) * sK, (isP ? 34 : 24) * sK, F, t * 22 + i * 2, fk, i + 1);
              drawFlame(p, h.x - 10 * sK, h.footY + 2, 4.5 * sK, (isP ? 22 : 16) * sK, F, t * 24 + i, fk * 0.88, i + 4);
              drawFlame(p, h.x + 10 * sK, h.footY + 2, 4.5 * sK, (isP ? 22 : 16) * sK, F, t * 23 + i + 1, fk * 0.88, i + 7);
            }
          }
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t >= 0.04 && t < 0.44) {
            var age = t - 0.04, fk = 1 - age / 0.4, drop = ease.outExpo(clamp(age / 0.1));
            for (var i = 0; i < allT.length; i++) {
              var h = allT[i], isP = h.id === primary.id;
              var topY = Math.max(4, h.headY - 46 * sK);
              var botY = topY + (h.footY - topY) * drop;
              // 弯曲晃动的离火瀑布（非死板直线）
              var prev = null;
              for (var s = 0; s <= 8; s++) {
                var q = s / 8, y = topY + (botY - topY) * q;
                var x = h.x + Math.sin(q * 8 - t * 24 + i * 2) * (isP ? 5.5 : 3.5) * sK;
                if (prev) p.beam(prev[0], prev[1], x, y, (isP ? 12 : 7.5) * fk * sK, function (uu, vv) { return vv < 0.4 ? WHITE : vv < 0.72 ? F[5] : F[2]; }, fk);
                prev = [x, y];
              }
              band(p, h.x, h.footY, (10 + (isP ? 32 : 20) * ease.outCubic(age / 0.4)) * sK, 0.22, 4.2 * fk, fk, F, null, age < 0.08);
            }
          }
          ps.draw(p, 'front'); lights.draw(p);
        },
      };
    },
  });

  // 14. 镇岳玄阵·护盾反震（施法者玄黄盾闪亮 + 锯齿熔金地震裂谷一路顶出三根刻面岩刺反震！）
  FX.register({
    id: 'item.zhenyue-formation-disk.proc',
    category: 'formation',
    name: '镇岳玄阵·护盾反震',
    subtitle: '阵法触发 · 玄盾裂谷岩刺反震',
    element: 'earth',
    elementLabel: '镇岳反震',
    targetMode: 'single',
    glyph: '震',
    accent: '#d97706',
    tags: ['玄黄龟岳盾闪亮', '熔金锯齿地震裂谷', '三根破土刻面岩刺'],
    desc: '镇岳玄阵触发：施法者凝出玄黄护盾，地面裂开炽热熔金地震裂谷直冲敌足，轰然顶出三根厚土岩刺反震来敌！',
    duration: 0.56,
    create: function (env) {
      var G = fit(FX.PAL.magma, 5), S = fit(FX.PAL.earth, 8);
      var R = new Rng(env.seed), o = env.origin, u = env.primaryTarget, sK = env.isPortrait ? 0.88 : 1.08;
      var rift = zigzag(R, o.frontX, o.footY - 2, u.x, u.footY - 2, 0.2, 0.36);
      var ps = new Particles({ rng: R, ground: function () { return u.footY; }, sparks: [WHITE, G[4], G[3], S[6]] });
      var t = 0, sent = false;
      return {
        duration: 0.56,
        countParticles: function () { return ps.list.length; },
        update: function (dt) {
          t += dt;
          if (!sent && t >= 0.14) {
            sent = true;
            env.hit({ targetIds: [o.id], skin: 'shield', shield: 260, badge: '镇岳护盾' });
            env.hit({ stop: 0.028, shake: 0.2, amp: 5.0, targetIds: [u.id], skin: 'gold', damage: Math.round(310 + R.range(-18, 28)), badge: '镇岳双抗反震' });
            for (var i = 0; i < 64; i++) {
              var a = -Math.PI / 2 + R.range(-1.3, 1.3), sp = R.range(100, 320) * sK;
              ps.spawn(i % 2 ? P.GRIT : P.SPARK, u.x + R.range(-12, 12), u.footY - 2, Math.cos(a) * sp, Math.sin(a) * sp, R.range(0.18, 0.38), R.pick([S[6], S[5], G[3]]), 2.2);
            }
          }
          ps.update(dt);
        },
        drawBack: function (p) {
          if (t >= 0.05 && t < 0.48) {
            var fk = 1 - smooth(0.24, 0.48, t);
            strokeBolt(p, rift, 3.0 * fk * sK, G, fk);
          }
          if (t >= 0.14) scorchFloor(p, u.x, u.footY, 32 * sK, 1 - clamp((t - 0.14) / 0.42), 1 - clamp((t - 0.14) / 0.42), 5);
          ps.draw(p, 'back');
        },
        draw: function (p) {
          if (t < 0.3) {
            var ok = 1 - t / 0.3;
            drawBaguaArray(p, o.x, o.y, 24 * sK, 24 * sK, t * 5, G[3], WHITE, ok, 6);
            drawFloatingRock(p, o.x, o.headY - 8 * sK, 6.5 * sK, G, ok);
          }
          // 敌方脚下轰然破土顶出三根立体刻面厚土岩刺！
          if (t >= 0.13) {
            var age = t - 0.13, fk = 1 - smooth(0.24, 0.43, age), erupt = ease.outBack(clamp(age / 0.09));
            drawFacetSpike(p, u.x - 13 * sK, u.footY + 2, 11 * sK, 28 * sK * erupt, -0.25, [S[1], S[3], S[6], G[3]], fk);
            drawFacetSpike(p, u.x + 13 * sK, u.footY + 2, 11 * sK, 26 * sK * erupt, 0.25, [S[1], S[3], S[6], G[3]], fk);
            drawFacetSpike(p, u.x, u.footY + 2, 15 * sK, 42 * sK * erupt, 0, [S[1], S[3], G[2], G[4]], fk);
            band(p, u.x, u.footY, (10 + 36 * ease.outCubic(clamp(age / 0.4))) * sK, 0.22, 4.6 * fk, fk, G, null, age < 0.08);
            if (age < 0.14) flare(p, u.x, u.y, 28 * sK * (1 - age / 0.14), 1 - age / 0.14, G);
          }
          ps.draw(p, 'front');
        },
      };
    },
  });
})(window);
