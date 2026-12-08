/** 雷劫、狱火之王与双极转换：天阶术法独有演出。 */
(window.DaohuaVFXModules = window.DaohuaVFXModules || []).push(function (VFX) {
  'use strict';

  VFX.register('ability.leijie', function (ctx) {
    // 雷劫每跳是一次独立命中/闪避事件，实战调度逐事件各播一次；目标可能是敌方、友方或施法者自身。
    var target = ctx.targetEl || (ctx.targetEls && ctx.targetEls[0]) || ctx.casterEl;
    if (!target) return;
    var s = VFX.scale();
    var end = VFX.clampStage(VFX.center(target), 30 * s, 28 * s);
    var head = VFX.head(target);
    var top = VFX.clampStage({ x: end.x + 10 * s, y: Math.min(head.y, end.y - 20 * s) - 96 * s }, 16, 10);
    // 落雷前的云端闪光：即刻可见，随后劫雷贯下。
    VFX.burst({ x: top.x, y: top.y, count: 5, shape: 'flare',
      colors: ['#d9f99d', '#ffffff'], radius: 12 * s, speed: [10, 30], life: [160, 260] });
    VFX.lightning({ from: top, to: end, delay: 40, duration: 190, branches: 3,
      color: '#bef264', glowColor: '#65a30d', coreColor: '#f7fee7', width: 3.4 * s });
    VFX.shockwave({ x: end.x, y: VFX.foot(target).y, tilt: 0.42, fromRadius: 10, toRadius: 44,
      color: '#a3e635', delay: 120, duration: 360 });
    VFX.burst({ x: end.x, y: end.y, delay: 110, count: ctx.hit === false ? 4 : 12, shape: 'spark',
      colors: ['#d9f99d', '#a3e635', '#ffffff'], speed: [52, 160], gravity: 140, life: [170, 340] });
  });

  VFX.register('ability.yuhuo-zhiwang', function (ctx) {
    var unit = ctx.casterEl || ctx.targetEl;
    if (!unit) return;
    var s = VFX.scale();
    var c = VFX.clampStage(VFX.center(unit), 52 * s, 45 * s);
    var f = VFX.clampStage(VFX.foot(unit), 42 * s, 17 * s);
    VFX.magicCircle({ x: f.x, y: f.y, radius: 56, style: 'blood',
      color: '#fb923c', secondaryColor: '#fde68a', rotationSpeed: 1.6, duration: 760 });
    // 余烬自全场向施法者汇聚，象征吞噬燃烧。
    for (var i = 0; i < 6; i++) {
      var angle = i * Math.PI / 3 + Math.PI / 6;
      var from = VFX.clampStage({ x: c.x + Math.cos(angle) * 96 * s, y: c.y + Math.sin(angle) * 58 * s }, 18, 18);
      VFX.streamer({ from: from, to: c, arc: -22 * s, width: 7 * s,
        color: '#fb923c', coreColor: '#fff7ed', delay: i * 28, duration: 360 });
    }
    VFX.shockwave({ x: f.x, y: f.y, tilt: 0.42, fromRadius: 18, toRadius: 72,
      color: '#f97316', delay: 380, duration: 520 });
    VFX.burst({ x: c.x, y: c.y - 8 * s, delay: 360, count: 18, shape: 'ember',
      colors: ['#fdba74', '#f97316', '#fef3c7'], speed: [30, 120], gravity: -60, life: [380, 760] });
  });

  function polarConversion(ctx, yin) {
    var unit = ctx.casterEl || ctx.targetEl;
    if (!unit) return;
    var s = VFX.scale();
    var center = VFX.clampStage(VFX.center(unit), 33 * s, 44 * s);
    var foot = VFX.clampStage(VFX.foot(unit), 44 * s, 17 * s);
    var light = yin ? '#c4b5fd' : '#fde68a';
    var accent = yin ? '#6d60bc' : '#fb923c';
    // 环先收束到施法者，再向外换色；阴阳的旋向相反。
    VFX.magicCircle({ x: foot.x, y: foot.y, radius: 48, style: 'bagua',
      color: accent, secondaryColor: light, rotationSpeed: yin ? -1.2 : 1.2, duration: 660 });
    VFX.shockwave({ x: center.x, y: center.y, fromRadius: 44, toRadius: 8,
      color: accent, duration: 260 });
    VFX.shockwave({ x: foot.x, y: foot.y, tilt: 0.42, fromRadius: 9, toRadius: 54,
      color: light, delay: 240, duration: 390 });
    VFX.burst({ x: center.x, y: center.y, delay: 240, count: 12, shape: yin ? 'wisp' : 'shard',
      colors: [light, accent, '#fff8ee'], speed: [24, 93], life: [220, 470] });
  }

  VFX.register('ability.shuangji-yin', function (ctx) { polarConversion(ctx, true); });
  VFX.register('ability.shuangji-yang', function (ctx) { polarConversion(ctx, false); });
});
