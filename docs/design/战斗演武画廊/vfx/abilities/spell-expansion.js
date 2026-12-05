/** 坠岳、浣溪沙、归虚、惊蛰：山印、流泉、敛符与紫电。 */
(window.DaohuaVFXModules = window.DaohuaVFXModules || []).push(function (VFX) {
  'use strict';

  function targets(ctx) {
    return ctx.targetEls?.length ? ctx.targetEls : ctx.targetEl ? [ctx.targetEl] : [];
  }

  VFX.register('ability.zhuiyue', function (ctx) {
    var foes = targets(ctx);
    var s = VFX.scale();
    var c = VFX.center(ctx.casterEl);
    VFX.magicCircle({ x: c.x, y: c.y - 28 * s, layer: 'sky', radius: 36, style: 'bagua',
      tilt: 0.87, color: '#f3cb89', duration: 400 });
    if (!foes.length) return;

    var group = VFX.groupBounds(foes);
    var land = VFX.clampStage({ x: group.cx, y: group.footY }, 56 * s, 18 * s);
    var summit = VFX.clampStage({ x: land.x, y: land.y - 148 * s }, 54 * s, 58 * s);
    var width = Math.min(116 * s, 53 * s + group.spanX * 0.24);
    VFX.custom({
      blend: 'source-over',
      duration: 360,
      draw: function (g, p) {
        var flight = Math.min(p / 0.78, 1);
        var y = VFX.lerp(summit.y, land.y, flight * flight);
        g.save();
        g.translate(land.x, y);
        g.scale(width, s);
        g.globalAlpha = Math.min(1, p * 9, (1 - p) * 4.6);
        var stone = g.createLinearGradient(0, -60, 0, 0);
        stone.addColorStop(0, '#f2cf94');
        stone.addColorStop(0.5, '#9c673f');
        stone.addColorStop(1, '#332724');
        g.fillStyle = stone;
        g.beginPath();
        g.moveTo(-1, -3);
        g.lineTo(-0.65, -36);
        g.lineTo(-0.31, -28);
        g.lineTo(0.1, -62);
        g.lineTo(0.42, -35);
        g.lineTo(0.67, -40);
        g.lineTo(1, -3);
        g.closePath();
        g.fill();
        g.restore();
      },
    });
    foes.forEach(function (unit) {
      var f = VFX.clampStage(VFX.foot(unit), 30 * s, 16 * s);
      VFX.groundCrack({ x: f.x, y: f.y, delay: 280, radius: 54, branches: 5, color: '#d9a45e', duration: 820 });
      VFX.burst({ x: f.x, y: f.y, delay: 280, count: 12, shape: 'shard',
        colors: ['#fbe0a8', '#ac7950'], angle: [-2.75, -0.4], speed: [55, 165], gravity: 200, life: [290, 610] });
    });
  });

  VFX.register('ability.huanxisha', function (ctx) {
    var s = VFX.scale();
    var origin = VFX.center(ctx.casterEl);
    var allies = targets(ctx);
    if (!allies.length && ctx.casterEl) allies = [ctx.casterEl];
    allies.forEach(function (unit) {
      var f = VFX.clampStage(VFX.foot(unit), 29 * s, 16 * s);
      var c = VFX.clampStage(VFX.center(unit), 26 * s, 32 * s);
      var from = unit === ctx.casterEl ? { x: c.x - 27 * s, y: f.y } : origin;
      VFX.streamer({ from: from, to: c, arc: -32 * s, width: 9 * s,
        color: '#5eead4', coreColor: '#ecfeff', duration: 320 });
      VFX.magicCircle({ x: f.x, y: f.y, radius: 50, style: 'water',
        color: '#4adbc6', secondaryColor: '#ccfbf1', delay: 190, duration: 710 });
      VFX.shockwave({ x: f.x, y: f.y, tilt: 0.42, fromRadius: 15, toRadius: 56,
        color: '#6de6e4', delay: 280, duration: 470 });
      VFX.burst({ x: f.x, y: f.y - 10 * s, delay: 280, radius: 21 * s, count: 13, shape: 'drop',
        colors: ['#5eead4', '#a5f3fc', '#ffffff'], angle: [-2.15, -1], speed: [42, 117], gravity: -28, life: [360, 640] });
    });
  });

  VFX.register('ability.guixu', function (ctx) {
    var s = VFX.scale();
    var unit = ctx.casterEl || ctx.targetEl;
    var c = VFX.clampStage(VFX.center(unit), 52 * s, 45 * s);
    var f = VFX.clampStage(VFX.foot(unit), 42 * s, 17 * s);
    VFX.magicCircle({ x: f.x, y: f.y, radius: 48, style: 'illusion',
      color: '#a5a4fc', secondaryColor: '#e9d5ff', rotationSpeed: -1.5, duration: 680 });
    for (var i = 0; i < 4; i++) {
      var angle = i * Math.PI / 2 + Math.PI / 4;
      var from = VFX.clampStage({ x: c.x + Math.cos(angle) * 78 * s, y: c.y + Math.sin(angle) * 53 * s }, 18, 18);
      VFX.artifact({ kind: 'talisman', x1: from.x, y1: from.y, x2: c.x, y2: c.y,
        size: 12 * s, arc: -14 * s, scaleTo: 0.24, color: '#a5a4fc', accentColor: '#f3e8ff', duration: 305 });
    }
    VFX.burst({ x: c.x, y: c.y, delay: 260, count: 13, shape: 'wisp',
      colors: ['#c4b5fd', '#ddd6fe', '#a2a7e7'], speed: [18, 85], turbulence: 38, life: [230, 560] });
  });

  VFX.register('ability.jingzhe', function (ctx) {
    var target = targets(ctx)[0];
    if (!target) return;
    var s = VFX.scale();
    var end = VFX.clampStage(VFX.center(target), 30 * s, 28 * s);
    var head = VFX.head(target);
    // 实战调度每个命中/闪避事件各播一次，只有演武点播会用一次调用演示三段。
    var count = ctx.previewHits || 1;
    for (var i = 0; i < count; i++) {
      var top = VFX.clampStage({ x: end.x + (18 - i * 18) * s, y: Math.min(head.y, end.y - 20 * s) - 80 * s }, 16, 10);
      var delay = 205 + i * 135;
      VFX.lightning({ from: top, to: end, delay: delay, duration: 165, branches: 2,
        color: '#a78bfa', glowColor: '#6d46ea', coreColor: '#f5edff', width: 3 * s });
      VFX.burst({ x: end.x, y: end.y, delay: delay + 70, count: ctx.hit === false ? 4 : 10, shape: 'spark',
        colors: ['#d8b4fe', '#c4b5fd', '#ffffff'], speed: [48, 145], gravity: 135, life: [170, 330] });
    }
    VFX.burst({ x: end.x, y: end.y - 12 * s, count: 6, shape: 'flare',
      colors: ['#a78bfa', '#d8b4fe'], radius: 13 * s, speed: [15, 40], life: [210, 320] });
  });
});
