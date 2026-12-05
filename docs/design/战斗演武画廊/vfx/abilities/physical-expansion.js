/** 罡气护体、迸裂、天罡断岳、惊鸿、负岳：凝气护身、破阵与外功起势。 */
(window.DaohuaVFXModules = window.DaohuaVFXModules || []).push(function (VFX) {
  'use strict';

  function targets(ctx) {
    return ctx.targetEls?.length ? ctx.targetEls : ctx.targetEl ? [ctx.targetEl] : [];
  }

  VFX.register('ability.gangqi-huti', function (ctx) {
    var unit = ctx.casterEl || ctx.targetEl;
    var s = VFX.scale();
    var foot = VFX.clampStage(VFX.foot(unit), 52 * s, 18 * s);
    VFX.magicCircle({ x: foot.x, y: foot.y, radius: 52, style: 'bagua', color: '#cda65e', duration: 880 });
    VFX.custom({
      blend: 'source-over',
      duration: 860,
      draw: function (g, p) {
        var open = VFX.lerp(0.65, 1, Math.min(1, p * 5));
        g.save();
        g.translate(foot.x, foot.y);
        g.scale(s * open, s * open);
        g.globalAlpha = Math.min(1, p * 8, (1 - p) * 2.5);
        var light = g.createLinearGradient(0, -104, 0, 0);
        light.addColorStop(0, 'rgba(255,231,168,0.48)');
        light.addColorStop(0.48, 'rgba(166,135,72,0.07)');
        light.addColorStop(1, 'rgba(227,190,101,0.19)');
        g.fillStyle = light;
        g.strokeStyle = 'rgba(255,225,153,0.82)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-44, -5);
        g.quadraticCurveTo(-65, -68, 0, -104);
        g.quadraticCurveTo(65, -68, 44, -5);
        g.quadraticCurveTo(0, 13, -44, -5);
        g.fill();
        g.stroke();
        g.beginPath();
        g.moveTo(-54, -39);
        g.lineTo(-22, -59);
        g.lineTo(0, -104);
        g.lineTo(22, -59);
        g.lineTo(54, -39);
        g.moveTo(-44, -5);
        g.lineTo(-22, -59);
        g.lineTo(22, -59);
        g.lineTo(44, -5);
        g.stroke();
        g.restore();
      },
    });
    VFX.burst({ x: foot.x, y: foot.y - 36 * s, radius: 24 * s, count: 12, shape: 'spark',
      colors: ['#cda65e', '#fff6d5'], angle: [-2.4, -0.7], speed: [30, 100], life: [360, 620] });
  });

  VFX.register('ability.benglie', function (ctx) {
    var s = VFX.scale();
    var origin = VFX.center(ctx.casterEl);
    VFX.burst({ x: origin.x, y: origin.y, radius: 29 * s, count: 22, shape: 'shard',
      colors: ['#ffcf84', '#da9256', '#ffd4b0'], speed: [70, 230], gravity: 240, life: [300, 590] });
    VFX.shockwave({ x: origin.x, y: origin.y, fromRadius: 24, toRadius: 68, color: '#e79a60', duration: 330 });
    targets(ctx).forEach(function (unit) {
      var foot = VFX.clampStage(VFX.foot(unit), 28 * s, 16 * s);
      VFX.streamer({ from: origin, to: foot, arc: -12 * s, width: 7 * s,
        color: '#e7a35d', coreColor: '#ffe4ae', duration: 255, headOrb: false });
      VFX.groundCrack({ x: foot.x, y: foot.y, delay: 270, radius: 57, color: '#f09b52', duration: 740 });
      VFX.shockwave({ x: foot.x, y: foot.y, delay: 270, tilt: 0.38,
        fromRadius: 10, toRadius: 66, color: '#ffc987', duration: 420 });
      VFX.burst({ x: foot.x, y: foot.y, delay: 270, count: 10, shape: 'shard',
        colors: ['#fff0ba', '#bb7042'], angle: [-2.7, -0.4], speed: [52, 130], gravity: 180, life: [280, 560] });
    });
  });

  VFX.register('ability.tiangang-duanyue', function (ctx) {
    var foes = targets(ctx);
    var s = VFX.scale();
    var axis = VFX.combatAxis(ctx.casterEl, foes);
    var c = VFX.clampStage(axis.start, 34 * s, 34 * s);
    VFX.slash({ x: c.x, y: c.y, angle: axis.angle, radius: 60, arcSpread: 1.9, thickness: 17,
      color: '#a7c1db', coreColor: '#f1f5f9', duration: 270 });
    if (!foes.length) return;

    // 长刀沿敌阵的实际排布扫过，横列和竖列使用同一分镜。
    var group = VFX.groupBounds(foes);
    var angle = foes.length > 1 ? group.axisAngle : axis.angle + Math.PI / 2;
    var span = group.majorSpan / 2 + 48 * s;
    var from = VFX.clampStage({ x: group.cx - Math.cos(angle) * span, y: group.cy - Math.sin(angle) * span }, 12, 16);
    var to = VFX.clampStage({ x: group.cx + Math.cos(angle) * span, y: group.cy + Math.sin(angle) * span }, 12, 16);
    VFX.slashLine({ x1: from.x, y1: from.y, x2: to.x, y2: to.y, delay: 235, width: 24 * s,
      color: '#a5bedb', coreColor: '#f8fafc', pierce: 0.03, duration: 450 });
    foes.forEach(function (unit) {
      var foot = VFX.clampStage(VFX.foot(unit), 30 * s, 16 * s);
      VFX.shockwave({ x: foot.x, y: foot.y, delay: 280, tilt: 0.32,
        fromRadius: 15, toRadius: 66, color: '#b9d3ed', duration: 470 });
    });
  });

  VFX.register('ability.jinghong', function (ctx) {
    var s = VFX.scale();
    var c = VFX.clampStage(VFX.center(ctx.casterEl || ctx.targetEl), 46 * s, 42 * s);
    [-1, 1].forEach(function (dir, index) {
      VFX.slash({ x: c.x + dir * 15 * s, y: c.y, radius: 53, thickness: 12, tilt: 0.56, rotation: -dir * 0.78,
        startAngle: dir > 0 ? -1.35 : 4.49, endAngle: dir > 0 ? 1.15 : 1.99,
        color: '#ffc865', coreColor: '#fffbea', duration: 510, delay: index * 38 });
    });
    VFX.burst({ x: c.x, y: c.y + 13 * s, radius: 21 * s, count: 20, shape: 'flare',
      colors: ['#ffc865', '#fffbea'], angle: [-2.6, -0.55], speed: [45, 130], life: [300, 650], trail: 4 });
  });

  VFX.register('ability.fuyue', function (ctx) {
    var s = VFX.scale();
    var foot = VFX.clampStage(VFX.foot(ctx.casterEl || ctx.targetEl), 57 * s, 17 * s);
    VFX.shockwave({ x: foot.x, y: foot.y, tilt: 0.37, fromRadius: 24, toRadius: 79,
      color: '#cc9d64', duration: 560 });
    [-1, 1].forEach(function (dir) {
      VFX.custom({
        blend: 'source-over',
        duration: 940,
        draw: function (g, p) {
          var rise = Math.min(1, p * 5);
          g.save();
          g.translate(foot.x + dir * 27 * s, foot.y + (1 - rise) * 28 * s);
          g.scale(dir * s, s);
          g.globalAlpha = Math.min(1, p * 7, (1 - p) * 3);
          g.fillStyle = '#5c4836';
          g.strokeStyle = '#e3b57b';
          g.lineWidth = 1.7;
          g.beginPath();
          g.moveTo(0, -6);
          g.lineTo(3, -52);
          g.lineTo(26, -73);
          g.lineTo(36, -38);
          g.lineTo(28, -2);
          g.closePath();
          g.fill();
          g.stroke();
          g.beginPath();
          g.moveTo(26, -73);
          g.lineTo(18, -34);
          g.lineTo(28, -2);
          g.stroke();
          g.restore();
        },
      });
    });
    VFX.burst({ x: foot.x, y: foot.y, radius: 33 * s, count: 14, shape: 'wisp',
      colors: ['#ddb680', '#936a48'], angle: [-3, -0.14], speed: [25, 85], life: [480, 760] });
  });
});
