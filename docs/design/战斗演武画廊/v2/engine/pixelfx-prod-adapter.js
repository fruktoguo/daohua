/**
 * 道化太初 · PixelFX V2 正式生产桥接适配器 (`window.DaohuaVFX`)
 *
 * 将 `DaoHuaPixelFX`（双缓冲 2x 原版复古像素引擎 + 全量 147 项 S 级特效与别名）
 * 无缝暴露为正式前端 `CombatVfxRuntime` 所需的标准 `DaohuaVfxGlobalApi` 契约：
 * - 默认固定 `pixelScale = 2`（2x 原版复古密度，极致流畅低帧耗）；
 * - 严格服从服务端权威：关闭画廊假伤害浮字、假死亡与整屏 transform 震屏；
 * - 完整守护后台不可见态：`document.visibilityState === 'hidden'` 阻止新特效与定时器累积；
 * - 精准区分主目标 (`targetEl`) 与次要目标 (`targetEls` 其余单位)，并实时跟随横竖屏锚点重排；
 * - `feedback.castRing` 与 9 大常驻阵盘返回 `{ stop(fadeMs), pulse(color, intensity), moveTo(x, y) }` 持久句柄。
 */
(function (global) {
  'use strict';

  var FX = global.DaoHuaPixelFX;
  if (!FX) return;

  var stage = null;
  var mountedStageEl = null;
  var mountMode = 'production';
  var persistSeq = 0;
  var comboByActor = Object.create(null);
  var pendingTimers = new Set();

  function isHiddenInProduction() {
    return mountMode === 'production' && typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  function clearPendingTimers() {
    pendingTimers.forEach(function (id) {
      clearTimeout(id);
    });
    pendingTimers.clear();
  }

  function fallbackUnit(side, w, h) {
    var isEnemy = side === 'enemy';
    var x = isEnemy ? w * 0.74 : w * 0.26;
    var y = h * 0.52;
    return {
      id: isEnemy ? 'enemy:fallback' : 'ally:fallback',
      x: x,
      y: y,
      headY: y - 24,
      footY: y + 26,
      w: 34,
      h: 50,
    };
  }

  function measureUnit(el, fallbackSide) {
    if (!stage) return null;
    if (el && typeof el.getBoundingClientRect === 'function') {
      var targetEl = el;
      if (typeof el.querySelector === 'function') {
        var avatarStage = el.querySelector('.arena-avatar-stage');
        if (avatarStage && typeof avatarStage.getBoundingClientRect === 'function') {
          var ar = avatarStage.getBoundingClientRect();
          if (ar && ar.width >= 16 && ar.height >= 16) {
            targetEl = avatarStage;
          }
        }
      }
      var m = stage.measureEl(targetEl);
      if (m && isFinite(m.x) && isFinite(m.y)) {
        var key = typeof el.getAttribute === 'function' ? (el.getAttribute('data-actor-key') || '') : '';
        return {
          id: key || fallbackSide || 'unit',
          x: m.x,
          y: m.y,
          headY: m.headY,
          footY: m.footY,
          w: Math.max(16, m.w || 32),
          h: Math.max(24, m.h || 48),
        };
      }
    }
    return null;
  }

  function measureList(els, fallbackSide) {
    var out = [];
    if (!els || !els.length) return out;
    for (var i = 0; i < els.length; i++) {
      var u = measureUnit(els[i], fallbackSide);
      if (u) out.push(u);
    }
    return out;
  }

  function averageCenter(units, fallback) {
    if (!units || !units.length) return fallback;
    var sx = 0, sy = 0, sf = 0, sh = 0;
    for (var i = 0; i < units.length; i++) {
      sx += units[i].x;
      sy += units[i].y;
      sf += units[i].footY;
      sh += units[i].headY;
    }
    var n = units.length;
    return {
      x: sx / n,
      y: sy / n,
      footY: sf / n,
      headY: sh / n,
      w: units[0].w,
      h: units[0].h,
    };
  }

  function detectPortrait(caster, primary) {
    if (!stage) return false;
    if (stage.cssH > stage.cssW * 1.05) return true;
    if (caster && primary) {
      var dx = Math.abs(primary.x - caster.x);
      var dy = Math.abs(primary.y - caster.y);
      if (dy > dx * 1.35 && dy > 40) return true;
    }
    return false;
  }

  function buildListRegistered() {
    var set = Object.create(null);
    var out = [];
    var byId = FX.byId || {};
    var aliases = FX.aliases || {};
    for (var k in byId) {
      if (Object.prototype.hasOwnProperty.call(byId, k) && !set[k]) {
        set[k] = true;
        out.push(k);
      }
    }
    for (var ak in aliases) {
      if (Object.prototype.hasOwnProperty.call(aliases, ak) && byId[aliases[ak]] && !set[ak]) {
        set[ak] = true;
        out.push(ak);
      }
    }
    return out;
  }

  var api = {
    isCanvasV2: true,
    isPixelFX: true,
    version: '3.0.0-pixelfx',

    mount: function (stageEl, skyEl, groundEl, opts) {
      if (!stageEl || !skyEl) return null;
      if (stage) {
        stage.dispose();
        stage = null;
      }
      clearPendingTimers();
      comboByActor = Object.create(null);
      mountedStageEl = stageEl;
      mountMode = (opts && opts.mode) || 'production';
      stage = new FX.PixelStage({
        shellEl: stageEl,
        groundHost: groundEl || skyEl,
        skyHost: skyEl,
        pixelScale: 2, // 2x 原版复古密度
        production: mountMode === 'production',
      });
      return stage;
    },

    unmount: function (expectedStageEl) {
      if (expectedStageEl && mountedStageEl && expectedStageEl !== mountedStageEl) return;
      clearPendingTimers();
      comboByActor = Object.create(null);
      if (stage) {
        stage.dispose();
        stage = null;
      }
      mountedStageEl = null;
    },

    dispose: function (expectedStageEl) {
      this.unmount(expectedStageEl);
    },

    resize: function () {
      if (stage) stage.resize();
    },

    clear: function () {
      clearPendingTimers();
      comboByActor = Object.create(null);
      if (stage) stage.clear(false);
    },

    has: function (id) {
      return !!FX.resolve(id);
    },

    listRegistered: function () {
      return buildListRegistered();
    },

    activeCount: function () {
      var active = stage ? stage.active.length : 0;
      var persistents = stage ? stage.persistents.length : 0;
      return { active: active, persistents: persistents, total: active + persistents };
    },

    after: function (ms, fn) {
      if (typeof fn !== 'function') return null;
      if (isHiddenInProduction()) return null;
      var id = setTimeout(function () {
        pendingTimers.delete(id);
        if (!isHiddenInProduction()) fn();
      }, Math.max(0, ms || 0));
      pendingTimers.add(id);
      return id;
    },

    flushModules: function () {
      // PixelFX V2 所有特效通过静态模块即时注册，保留空操作兼容旧接口
    },

    play: function (id, ctx) {
      if (!stage || !id) return null;
      if (isHiddenInProduction()) return null;
      var fxDef = FX.resolve(id);
      if (!fxDef) return null;

      ctx = ctx || {};
      stage.resize();
      var side = ctx.side === 'enemy' ? 'enemy' : 'ally';
      var oppSide = side === 'enemy' ? 'ally' : 'enemy';

      var caster = measureUnit(ctx.casterEl, side) || fallbackUnit(side, stage.w, stage.h);
      var targetListRaw = ctx.targetEls && ctx.targetEls.length ? ctx.targetEls : (ctx.targetEl ? [ctx.targetEl] : []);
      var primaryEl = ctx.targetEl || targetListRaw[0] || ctx.casterEl || null;
      var primary = measureUnit(primaryEl, oppSide) || caster;

      var secondaries = [];
      for (var i = 0; i < targetListRaw.length; i++) {
        if (targetListRaw[i] === primaryEl) continue;
        var su = measureUnit(targetListRaw[i], oppSide);
        if (su) secondaries.push(su);
      }

      var allies = measureList(ctx.allyEls, 'ally');
      var enemies = measureList(ctx.enemyEls, 'enemy');
      var isPortrait = detectPortrait(caster, primary);

      var attackVariant = ctx.attackVariant;
      if (id === 'feedback.attack' && attackVariant === undefined) {
        var ak = ctx.attackerKey || side;
        var cur = comboByActor[ak] || 0;
        comboByActor[ak] = (cur + 1) % 6;
        attackVariant = cur;
      }

      var extra = {
        side: side,
        attackerKey: ctx.attackerKey,
        attackVariant: attackVariant,
        resultVariant: ctx.resultVariant,
        element: ctx.element || (ctx.skill && ctx.skill.element) || 'none',
        castMs: ctx.castMs || ctx.durationMs || (ctx.skill && ctx.skill.castMilliseconds) || 1200,
        crit: !!ctx.crit,
        broken: !!ctx.broken,
        parried: !!ctx.parried,
        hit: ctx.hit !== false,
        damage: ctx.damage,
        morphed: !!ctx.morphed,
      };

      // 阵盘与吟唱环：创建常驻持久化大阵并返回标准 VfxPersistentHandle
      var isFormationPersistent = id.indexOf('item.') === 0 && id.slice(-15) === '-formation-disk';
      var isPersistentMode = id === 'feedback.castRing' || isFormationPersistent || !!fxDef.isPersistentOnly;

      if (isPersistentMode && typeof fxDef.createPersistent === 'function') {
        var persistKey = 'prod:' + id + ':' + (++persistSeq);
        var anchorEl = ctx.casterEl || primaryEl;
        var lastAnchor = {
          x: primary.x,
          y: primary.y,
          headY: primary.headY,
          footY: primary.footY,
          w: primary.w,
          h: primary.h,
          halfW: Math.max(22, primary.w * 0.65),
          halfH: Math.max(26, primary.h * 0.55),
        };
        var overridePos = null;
        var resolveAnchor = function () {
          if (overridePos) {
            return {
              x: overridePos.x,
              y: overridePos.y,
              headY: overridePos.y - lastAnchor.h * 0.5,
              footY: overridePos.y + lastAnchor.h * 0.5,
              w: lastAnchor.w,
              h: lastAnchor.h,
              halfW: lastAnchor.halfW,
              halfH: lastAnchor.halfH,
            };
          }
          if (anchorEl && stage) {
            var curM = measureUnit(anchorEl, side);
            if (curM) {
              lastAnchor = {
                x: curM.x,
                y: curM.y,
                headY: curM.headY,
                footY: curM.footY,
                w: curM.w,
                h: curM.h,
                halfW: Math.max(22, curM.w * 0.65),
                halfH: Math.max(26, curM.h * 0.55),
              };
            }
          }
          return lastAnchor;
        };

        var persistentEntry = stage.setPersistent(persistKey, fxDef, {
          side: side,
          isPortrait: isPortrait,
          extra: extra,
          resolveAnchor: resolveAnchor,
        });
        if (!persistentEntry) return null;

        // 9 大阵盘落阵初启瞬间叠加一次酷炫开阵爆发
        if (isFormationPersistent && typeof fxDef.create === 'function') {
          stage.spawn(fxDef, {
            caster: caster,
            primaryTarget: primary,
            secondaryTargets: secondaries,
            targets: [primary].concat(secondaries),
            allies: allies,
            enemies: enemies,
            allyCenter: averageCenter(allies, caster),
            sideCenter: averageCenter(allies, primary),
            isPortrait: isPortrait,
            extra: extra,
          });
        }

        var localStage = stage;
        return {
          stop: function (fadeMs) {
            if (localStage) localStage.stopPersistent(persistKey, fadeMs);
          },
          pulse: function (color, intensity) {
            if (localStage) localStage.pulsePersistent(persistKey, color, intensity);
          },
          moveTo: function (x, y) {
            if (!localStage) return;
            var sx = localStage.w / Math.max(1, localStage.cssW);
            var sy = localStage.h / Math.max(1, localStage.cssH);
            overridePos = { x: x * sx, y: y * sy };
          },
        };
      }

      // 阵盘触发反击：先脉动关联的常驻阵盘
      if (ctx.formationHandle && typeof ctx.formationHandle.pulse === 'function') {
        ctx.formationHandle.pulse();
      }

      var entry = stage.spawn(fxDef, {
        caster: caster,
        primaryTarget: primary,
        secondaryTargets: secondaries,
        targets: [primary].concat(secondaries),
        allies: allies,
        enemies: enemies,
        allyCenter: averageCenter(allies, caster),
        sideCenter: averageCenter(side === 'enemy' ? allies : enemies, primary),
        isPortrait: isPortrait,
        extra: extra,
      });

      return entry ? Math.round(entry.duration * 1000) : 0;
    },
  };

  global.DaohuaVFX = api;
})(window);
