/** 筑基六经的入战一瞬；借周天异象区分心法，不表示额外的战斗状态。 */
(window.DaohuaVFXModules = window.DaohuaVFXModules || []).push(function (VFX) {
  'use strict';

  function anchors(ctx) {
    var unit = ctx.casterEl || ctx.targetEl;
    var s = VFX.scale();
    return {
      s: s,
      center: VFX.clampStage(VFX.center(unit), 49 * s, 40 * s),
      foot: VFX.clampStage(VFX.foot(unit), 44 * s, 18 * s),
    };
  }

  VFX.register('ability.taibai-jianjing', function (ctx) {
    var a = anchors(ctx);
    var c = a.center;
    var s = a.s;
    VFX.magicCircle({ x: a.foot.x, y: a.foot.y, radius: 51, style: 'sword',
      color: '#e8c076', secondaryColor: '#f8fafc', duration: 800 });
    // 五道窄锋归鞘于身，不让剑经的入场误读为对外攻击。
    for (var i = -2; i <= 2; i++) {
      var from = VFX.clampStage({ x: c.x + i * 25 * s, y: c.y + (Math.abs(i) * 13 - 74) * s }, 12, 10);
      VFX.slashLine({ x1: from.x, y1: from.y, x2: c.x + i * 4 * s, y2: c.y - 5 * s,
        delay: Math.abs(i) * 50, duration: 330, width: 6 * s, ringCount: 1,
        color: '#e6c684', coreColor: '#ffffff', pierce: 0 });
    }
  });

  VFX.register('ability.ziwei-dongxuan', function (ctx) {
    var a = anchors(ctx);
    var s = a.s;
    var c = VFX.clampStage({ x: a.center.x, y: a.center.y - 35 * s }, 58 * s, 33 * s);
    var stars = [[-49, 5], [-31, -8], [-8, -12], [13, -22], [40, -16], [42, 5], [17, 9]];
    VFX.custom({
      duration: 1180,
      draw: function (g, p) {
        g.save();
        g.translate(c.x, c.y);
        g.scale(s, s);
        g.globalAlpha = Math.min(1, p * 6, (1 - p) * 3);
        g.strokeStyle = '#b8a1ff';
        g.lineWidth = 1.55;
        g.beginPath();
        stars.forEach(function (pt, i) {
          if (i === 0) g.moveTo(pt[0], pt[1]);
          else g.lineTo(pt[0], pt[1]);
        });
        g.lineTo(stars[3][0], stars[3][1]);
        g.stroke();
        g.fillStyle = '#f3e8ff';
        stars.forEach(function (pt, i) {
          var r = 2.35 + 0.65 * Math.cos(p * 11 + i);
          g.beginPath();
          g.arc(pt[0], pt[1], r, 0, Math.PI * 2);
          g.fill();
        });
        g.restore();
      },
    });
    VFX.burst({ x: c.x, y: c.y, radius: 42 * s, count: 15, shape: 'flare',
      colors: ['#c4b5fd', '#879bff', '#eee8ff'], speed: [12, 36], life: [470, 910] });
  });

  VFX.register('ability.xuanyue-zhenyuan', function (ctx) {
    var a = anchors(ctx);
    var f = a.foot;
    var s = a.s;
    VFX.magicCircle({ x: f.x, y: f.y, radius: 61, style: 'bagua', color: '#c29b6f',
      secondaryColor: '#f4debb', rotationSpeed: 0.28, duration: 1050 });
    // 山魄是脚下低伏的层峦，不遮住人形、也不冒充临时护盾。
    [-1, 1].forEach(function (dir) {
      VFX.custom({
        blend: 'source-over',
        duration: 1050,
        draw: function (g, p) {
          g.save();
          g.translate(f.x + dir * 17 * s, f.y);
          g.scale(dir * s, s * VFX.lerp(0.55, 1, Math.min(p * 4, 1)));
          g.globalAlpha = Math.min(0.88, p * 5, (1 - p) * 2);
          var veil = g.createLinearGradient(0, -56, 0, 0);
          veil.addColorStop(0, '#eac68f');
          veil.addColorStop(0.34, '#937658');
          veil.addColorStop(1, 'rgba(83,68,53,0)');
          g.fillStyle = veil;
          g.beginPath();
          g.moveTo(-8, 0);
          g.lineTo(11, -27);
          g.lineTo(23, -23);
          g.lineTo(42, -56);
          g.lineTo(55, -30);
          g.lineTo(70, -23);
          g.lineTo(81, 0);
          g.closePath();
          g.fill();
          g.restore();
        },
      });
    });
  });

  VFX.register('ability.huangting-jing', function (ctx) {
    var a = anchors(ctx);
    var c = a.center;
    var f = a.foot;
    var s = a.s;
    VFX.pillar({ x: f.x, y: f.y, width: 30, height: 102, helixCount: 1, helixTurns: 1.4,
      color: '#d6a950', coreColor: '#fff2c0', duration: 980, sparks: false });
    [-1, 1].forEach(function (dir) {
      VFX.streamer({ from: { x: f.x + dir * 27 * s, y: f.y }, to: { x: c.x, y: c.y - 14 * s },
        arc: dir * 31 * s, color: '#d7d687', coreColor: '#fff5cd', width: 7 * s, duration: 610 });
    });
    VFX.burst({ x: c.x, y: c.y - 14 * s, delay: 520, count: 10, shape: 'orb',
      colors: ['#f8d873', '#fff7d1', '#d3df9c'], speed: [22, 76], life: [320, 640] });
  });

  VFX.register('ability.yinfu-jing', function (ctx) {
    var a = anchors(ctx);
    var f = a.foot;
    var c = a.center;
    var s = a.s;
    VFX.magicCircle({ x: f.x, y: f.y, radius: 57, style: 'bagua', color: '#59c7b5',
      secondaryColor: '#b9fbec', rotationSpeed: -0.72, duration: 1050 });
    for (var i = 0; i < 3; i++) {
      var dir = i - 1;
      VFX.artifact({ kind: 'talisman', x1: f.x + dir * 38 * s, y1: f.y,
        x2: c.x + dir * 27 * s, y2: c.y - (32 + (1 - Math.abs(dir)) * 18) * s,
        size: 13 * s, color: '#348d83', accentColor: '#d1fae5', glowColor: '#60d7bf',
        arc: -20 * s, delay: i * 90, duration: 620 });
    }
  });

  VFX.register('ability.chengfeng-yuxu', function (ctx) {
    var a = anchors(ctx);
    var c = a.center;
    var f = a.foot;
    var s = a.s;
    VFX.shockwave({ x: f.x, y: f.y, tilt: 0.32, fromRadius: 13, toRadius: 61, color: '#9cdbd9', duration: 520 });
    [0, 1, 2].forEach(function (i) {
      var dir = i % 2 ? -1 : 1;
      var y = f.y - (12 + i * 26) * s;
      VFX.streamer({ from: { x: c.x - dir * 48 * s, y: y }, to: { x: c.x + dir * 47 * s, y: y - 33 * s },
        arc: -dir * 30 * s, wobble: 4 * s, width: (8 - i) * s, headOrb: false,
        color: i === 1 ? '#90d1d7' : '#b5f2e4', coreColor: '#f0fdfa', delay: i * 95, duration: 450 });
    });
    VFX.burst({ x: f.x, y: f.y - 12 * s, radius: 22 * s, count: 16, shape: 'wisp',
      colors: ['#d5f6f3', '#7acac2'], angle: [-2.8, -0.37], gravity: -50, speed: [34, 92], life: [330, 660] });
  });
});
