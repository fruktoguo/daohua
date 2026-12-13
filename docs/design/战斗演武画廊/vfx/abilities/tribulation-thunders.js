/**
 * 金丹九重天劫五阶天雷共享战斗特效：
 *   一阶 · ability.tribulation-yimu    乙木神雷（银青木雷柱 + 树杈支脉 + 麻痹电星）
 *   二阶 · ability.tribulation-binghuo 丙火劫雷（炽红金火雷柱 + 焚地血阵 + 业火余烬）
 *   三阶 · ability.tribulation-jiuxiao 九霄天雷（紫金三连错峰神雷 + 雷印扩散环）
 *   四阶 · ability.tribulation-dutian  都天神雷（暗紫雷眼 + 裂盾重劈 + 逆向抽灵电链）
 *   五阶 · ability.tribulation-jimie   寂灭黑雷（全黑虚空吞噬柱 + 惨白裂空电弧 + 归寂时停震波）
 *
 * 所有招式总视觉节奏均严控在 <= 600ms，高密粒子与零硬边光晕并重，兼容横竖屏与无头测试沙盒。
 */
(window.DaohuaVFXModules = window.DaohuaVFXModules || []).push(function (VFX) {
  'use strict';
  if (!VFX) return;

  function resolveTarget(ctx) {
    return ctx.targetEl || (ctx.targetEls && ctx.targetEls[0]) || ctx.casterEl;
  }

  function resolveTopAnchor(target, s, offsetX, lift) {
    var end = VFX.clampStage(VFX.center(target), 28 * s, 26 * s);
    var head = VFX.head(target);
    var top = VFX.clampStage(
      { x: end.x + (offsetX || 0) * s, y: Math.min(head.y, end.y - 22 * s) - (lift || 104) * s },
      14,
      8,
    );
    return { end: end, foot: VFX.clampStage(VFX.foot(target), 28 * s, 14 * s), top: top };
  }

  // ================= 1. 一阶 · 乙木神雷（银青电芒 · 单劈 + 麻痹） =================
  VFX.register('ability.tribulation-yimu', function (ctx) {
    var target = resolveTarget(ctx);
    if (!target) return;
    var s = VFX.scale();
    var p = resolveTopAnchor(target, s, 8, 102);

    VFX.burst({
      x: p.top.x, y: p.top.y, count: 8, shape: 'flare',
      colors: ['#a7f9db', '#4ce0ad', '#ffffff'], radius: 14 * s, speed: [14, 42], life: [140, 240],
    });
    VFX.pillar({
      x: p.end.x, y: p.foot.y, height: Math.max(88 * s, p.foot.y - p.top.y),
      width: 18 * s, color: '#4ce0ad', coreColor: '#f0fdf4', delay: 45, duration: 220,
    });
    VFX.lightning({
      from: p.top, to: p.end, delay: 40, duration: 220, branches: 4,
      color: '#5be4a8', glowColor: '#10b981', coreColor: '#ffffff', width: 3.6 * s,
    });
    VFX.groundCrack({
      x: p.end.x, y: p.foot.y, radius: 34 * s, color: '#4ce0ad', delay: 95, duration: 420,
    });
    VFX.shockwave({
      x: p.end.x, y: p.foot.y, tilt: 0.42, fromRadius: 8, toRadius: 48,
      color: '#5be4a8', delay: 95, duration: 340,
    });
    VFX.burst({
      x: p.end.x, y: p.end.y, delay: 90, count: ctx.hit === false ? 6 : 16, shape: 'spark',
      colors: ['#a7f9db', '#5be4a8', '#ffffff'], speed: [60, 180], gravity: 150, life: [180, 380],
    });
  });

  // ================= 2. 二阶 · 丙火劫雷（炽红劫火柱 + 业火余焰） =================
  VFX.register('ability.tribulation-binghuo', function (ctx) {
    var target = resolveTarget(ctx);
    if (!target) return;
    var s = VFX.scale();
    var p = resolveTopAnchor(target, s, -10, 112);

    VFX.cinematicDim({ duration: 420, intensity: 0.22, color: '#2b0b08' });
    VFX.magicCircle({
      x: p.end.x, y: p.foot.y, radius: 46, style: 'blood',
      color: '#f97316', secondaryColor: '#fef08a', rotationSpeed: 2.1, duration: 520,
    });
    VFX.pillar({
      x: p.end.x, y: p.foot.y, height: Math.max(98 * s, p.foot.y - p.top.y),
      width: 24 * s, color: '#fb923c', coreColor: '#fffbeb', delay: 55, duration: 250,
    });
    VFX.lightning({
      from: p.top, to: p.end, delay: 45, duration: 240, branches: 5,
      color: '#fb923c', glowColor: '#dc2626', coreColor: '#fef9c3', width: 4.4 * s,
    });
    VFX.quake({ intensity: 3.5 * s, duration: 180, delay: 80 });
    VFX.groundCrack({
      x: p.end.x, y: p.foot.y, radius: 44 * s, color: '#f97316', delay: 95, duration: 460,
    });
    VFX.shockwave({
      x: p.end.x, y: p.foot.y, tilt: 0.42, fromRadius: 10, toRadius: 62,
      color: '#f97316', delay: 90, duration: 380,
    });
    VFX.burst({
      x: p.end.x, y: p.end.y, delay: 85, count: ctx.hit === false ? 8 : 22, shape: 'ember',
      colors: ['#fde047', '#fb923c', '#ef4444', '#ffffff'], speed: [48, 175], gravity: -70, life: [220, 460],
    });
  });

  // ================= 3. 三阶 · 九霄天雷（紫金三连错峰天雷 + 雷印扩散） =================
  VFX.register('ability.tribulation-jiuxiao', function (ctx) {
    var target = resolveTarget(ctx);
    if (!target) return;
    var s = VFX.scale();
    var end = VFX.clampStage(VFX.center(target), 28 * s, 26 * s);
    var foot = VFX.clampStage(VFX.foot(target), 28 * s, 14 * s);
    var head = VFX.head(target);
    var baseTopY = Math.min(head.y, end.y - 24 * s) - 116 * s;

    VFX.cinematicDim({ duration: 480, intensity: 0.28, color: '#1a0c2e' });
    VFX.burst({
      x: end.x, y: baseTopY, count: 10, shape: 'flare',
      colors: ['#e9d5ff', '#c084fc', '#fde047', '#ffffff'], radius: 16 * s, speed: [16, 48], life: [140, 260],
    });
    var offsets = [-24, 24, 0];
    var widths = [3.6, 4.2, 5.2];
    for (var i = 0; i < 3; i++) {
      var d = i * 82;
      var top = VFX.clampStage({ x: end.x + offsets[i] * s, y: baseTopY }, 14, 8);
      VFX.lightning({
        from: top, to: end, delay: d, duration: 200, branches: 4 + i,
        color: i === 2 ? '#fde047' : '#c084fc', glowColor: '#7e22ce', coreColor: '#ffffff', width: widths[i] * s,
      });
      VFX.shockwave({
        x: end.x, y: foot.y, tilt: 0.42, fromRadius: 8 + i * 3, toRadius: 46 + i * 12,
        color: i === 2 ? '#facc15' : '#a855f7', delay: d + 65, duration: 300,
      });
      VFX.burst({
        x: end.x, y: end.y, delay: d + 60, count: ctx.hit === false ? 5 : 10, shape: 'spark',
        colors: ['#e9d5ff', '#a855f7', '#fde047', '#ffffff'], speed: [60, 200], gravity: 130, life: [160, 320],
      });
    }
    VFX.quake({ intensity: 4.8 * s, duration: 220, delay: 180 });
    VFX.groundCrack({
      x: end.x, y: foot.y, radius: 52 * s, color: '#c084fc', delay: 195, duration: 400,
    });
  });

  // ================= 4. 四阶 · 都天神雷（暗紫雷眼 + 裂盾重劈 + 噬灵逆链） =================
  VFX.register('ability.tribulation-dutian', function (ctx) {
    var target = resolveTarget(ctx);
    if (!target) return;
    var s = VFX.scale();
    var p = resolveTopAnchor(target, s, 0, 122);

    VFX.cinematicDim({ duration: 540, intensity: 0.38, color: '#140826' });
    VFX.magicCircle({
      x: p.top.x, y: p.top.y + 10 * s, radius: 38, style: 'thunder',
      color: '#a855f7', secondaryColor: '#e9d5ff', rotationSpeed: -2.8, duration: 460,
    });
    VFX.pillar({
      x: p.end.x, y: p.foot.y, height: Math.max(108 * s, p.foot.y - p.top.y),
      width: 30 * s, color: '#9333ea', coreColor: '#faf5ff', delay: 70, duration: 280,
    });
    VFX.lightning({
      from: p.top, to: p.end, delay: 60, duration: 280, branches: 7,
      color: '#c084fc', glowColor: '#581c87', coreColor: '#ffffff', width: 5.6 * s,
    });
    // 4 道逆向抽灵蓝紫电链（象征破盾 + 抽干 20% 灵力并追加真伤）
    for (var i = 0; i < 4; i++) {
      var ang = (i * Math.PI) / 2 + Math.PI / 4;
      var pullTo = VFX.clampStage(
        { x: p.top.x + Math.cos(ang) * 28 * s, y: p.top.y + 12 * s + Math.sin(ang) * 18 * s },
        14,
        10,
      );
      VFX.streamer({
        from: p.end, to: pullTo, arc: (i % 2 === 0 ? 1 : -1) * 22 * s, width: 4.2 * s,
        color: '#38bdf8', coreColor: '#e0f2fe', delay: 110 + i * 28, duration: 300,
      });
    }
    VFX.quake({ intensity: 6.2 * s, duration: 240, delay: 90 });
    VFX.groundCrack({
      x: p.end.x, y: p.foot.y, radius: 60 * s, color: '#a855f7', delay: 110, duration: 460,
    });
    VFX.shockwave({
      x: p.end.x, y: p.foot.y, tilt: 0.42, fromRadius: 12, toRadius: 76,
      color: '#a855f7', delay: 100, duration: 380,
    });
    VFX.shockwave({
      x: p.end.x, y: p.end.y, fromRadius: 10, toRadius: 56,
      color: '#38bdf8', delay: 140, duration: 320,
    });
    VFX.burst({
      x: p.end.x, y: p.end.y, delay: 95, count: ctx.hit === false ? 8 : 26, shape: 'shard',
      colors: ['#c084fc', '#38bdf8', '#f5d0fe', '#ffffff'], speed: [70, 230], gravity: 120, life: [200, 420],
    });
  });

  // ================= 5. 五阶 · 寂灭黑雷（压轴全黑吞噬电柱 + 惨白裂空 + 归寂时停） =================
  VFX.register('ability.tribulation-jimie', function (ctx) {
    var target = resolveTarget(ctx);
    if (!target) return;
    var s = VFX.scale();
    var p = resolveTopAnchor(target, s, 0, 136);

    // 极深墨黑天劫幕布 + 反相归寂八卦阵
    VFX.cinematicDim({ duration: 580, intensity: 0.62, color: '#030306' });
    VFX.magicCircle({
      x: p.end.x, y: p.foot.y, radius: 64, style: 'bagua',
      color: '#0b0b12', secondaryColor: '#e2e8f0', rotationSpeed: -1.4, duration: 560,
    });

    // 自定义绘制全黑吞噬天雷柱主体与惨白电弧裂纹（不走加法光晕避免洗白成普通白雷）
    VFX.custom({
      layer: 'sky',
      delay: 40,
      duration: 460,
      draw: function (c2d, progress) {
        if (!c2d) return;
        var alpha = progress < 0.18
          ? progress / 0.18
          : (progress < 0.58 ? 1 : Math.max(0, 1 - (progress - 0.58) / 0.42));
        if (alpha <= 0.01) return;
        var halfW = (20 + (1 - progress) * 14) * s * (progress < 0.2 ? 0.55 + progress * 2.25 : 1);
        var topY = Math.max(0, p.top.y - 24 * s);
        var botY = p.foot.y + 4 * s;
        var cx = p.end.x;

        c2d.save();
        // 外层惨白冷银撕裂辉边
        c2d.globalAlpha = alpha * 0.78;
        c2d.fillStyle = '#e2e8f0';
        c2d.fillRect(cx - halfW - 3.5 * s, topY, (halfW + 3.5 * s) * 2, botY - topY);

        // 中层深渊紫黑吞噬鞘
        c2d.globalAlpha = alpha * 0.94;
        c2d.fillStyle = '#120d1f';
        c2d.fillRect(cx - halfW - 1.2 * s, topY, (halfW + 1.2 * s) * 2, botY - topY);

        // 绝对虚空黑芯（核心黑雷本色）
        c2d.globalAlpha = alpha;
        c2d.fillStyle = '#030306';
        c2d.fillRect(cx - halfW * 0.82, topY, halfW * 1.64, botY - topY);

        // 柱心锯齿惨白裂纹 + 落点黑洞视界圆环
        c2d.globalAlpha = alpha * 0.9;
        c2d.strokeStyle = '#f8fafc';
        c2d.lineWidth = Math.max(1.2, 1.8 * s);
        c2d.beginPath();
        var segs = 9;
        for (var i = 0; i <= segs; i++) {
          var tSeg = i / segs;
          var yy = topY + (botY - topY) * tSeg;
          var jitter = i === 0 || i === segs ? 0 : Math.sin(i * 11.7 + progress * 26) * halfW * 0.55;
          if (i === 0) c2d.moveTo(cx + jitter, yy);
          else c2d.lineTo(cx + jitter, yy);
        }
        c2d.stroke();

        // 归寂黑洞视界环
        var ringR = (16 + progress * 46) * s;
        c2d.globalAlpha = alpha * 0.85;
        c2d.fillStyle = '#050509';
        c2d.beginPath();
        c2d.arc(cx, p.end.y, Math.max(4, (1 - progress) * 24 * s), 0, Math.PI * 2);
        c2d.fill();
        c2d.strokeStyle = '#cbd5e1';
        c2d.lineWidth = Math.max(1.2, 2.2 * s * (1 - progress * 0.6));
        c2d.beginPath();
        c2d.arc(cx, p.end.y, ringR, 0, Math.PI * 2);
        c2d.stroke();
        c2d.restore();
      },
    });

    // 主黑雷劈落与双侧惨白裂空电弧
    VFX.lightning({
      from: p.top, to: p.end, delay: 45, duration: 310, branches: 8,
      color: '#1e1b2e', glowColor: '#020205', coreColor: '#e2e8f0', width: 6.4 * s,
    });
    VFX.lightning({
      from: VFX.clampStage({ x: p.top.x - 24 * s, y: p.top.y }, 10, 6),
      to: p.end, delay: 75, duration: 240, branches: 4,
      color: '#94a3b8', glowColor: '#0f172a', coreColor: '#ffffff', width: 2.6 * s,
    });
    VFX.lightning({
      from: VFX.clampStage({ x: p.top.x + 24 * s, y: p.top.y }, 10, 6),
      to: p.end, delay: 95, duration: 240, branches: 4,
      color: '#94a3b8', glowColor: '#0f172a', coreColor: '#ffffff', width: 2.6 * s,
    });
    // 先墨黑内吸坍缩，再爆归寂惨白时停震波
    VFX.shockwave({
      x: p.end.x, y: p.end.y, fromRadius: 68, toRadius: 10,
      color: '#1e1b2e', delay: 20, duration: 150,
    });
    VFX.shockwave({
      x: p.end.x, y: p.foot.y, tilt: 0.42, fromRadius: 12, toRadius: 92,
      color: '#e2e8f0', delay: 130, duration: 400,
    });
    VFX.quake({ intensity: 8.5 * s, duration: 290, delay: 80 });
    VFX.groundCrack({
      x: p.end.x, y: p.foot.y, radius: 74 * s, color: '#cbd5e1', delay: 105, duration: 470,
    });
    VFX.burst({
      x: p.end.x, y: p.end.y, delay: 95, count: 30, shape: 'shard',
      colors: ['#0b0b12', '#334155', '#e2e8f0', '#ffffff'], speed: [75, 250], gravity: 90, life: [220, 460],
    });
  });
});
