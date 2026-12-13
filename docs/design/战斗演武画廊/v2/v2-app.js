/**
 * 道化太初 · 战斗演武画廊 V2 主控制器（原版 UI 骨架 + 横/竖/竖屏全屏 + PixelFX 爆发/常驻双态调度）
 */
(function (global) {
  'use strict';

  var FX = global.DaoHuaPixelFX;
  var AVATAR_BASE = '../../../../frontend/public/avatars/';

  var ALLY_ROSTER = [
    { id: 'ally-0', name: '凌虚子', role: '剑修 · 主攻', avatar: 'player-male.webp', maxHp: 1400, maxMp: 600 },
    { id: 'ally-1', name: '青蘅', role: '丹音 · 灵师', avatar: 'avatar-wood-female.webp', maxHp: 1080, maxMp: 820 },
    { id: 'ally-2', name: '玄岳', role: '体修 · 镇守', avatar: 'avatar-body-male.webp', maxHp: 1850, maxMp: 420 },
    { id: 'ally-3', name: '云裳', role: '阵修 · 秘术', avatar: 'avatar-magic-female.webp', maxHp: 1120, maxMp: 780 },
    { id: 'ally-4', name: '墨渊', role: '符修 · 破阵', avatar: 'avatar-star-male.webp', maxHp: 1260, maxMp: 720 },
  ];

  var ENEMY_ROSTER = [
    { id: 'enemy-0', name: '魔化巨猿', role: '玄妖 · 前锋', avatar: 'demon-ape.webp', maxHp: 3200, maxMp: 500 },
    { id: 'enemy-1', name: '妖化暴兔', role: '妖兽 · 突袭', avatar: 'demonized-rabbit.webp', maxHp: 2200, maxMp: 400 },
    { id: 'enemy-2', name: '星炎魔鸦', role: '火妖 · 术士', avatar: 'star-flame-crow.webp', maxHp: 2400, maxMp: 650 },
    { id: 'enemy-3', name: '枯木树妖', role: '木妖 · 镇守', avatar: 'wood-spirit.webp', maxHp: 3600, maxMp: 520 },
    { id: 'enemy-4', name: '赤棘毒蜥', role: '毒妖 · 妖王', avatar: 'crimson-thorn-lizard.webp', maxHp: 2900, maxMp: 580 },
  ];

  var CATEGORIES = [
    { key: 'all', label: '全部' },
    { key: 'tribulation', label: '金丹渡劫·五雷劫', highlight: true },
    { key: 'physical', label: '外功绝学' },
    { key: 'spell', label: '内功法术' },
    { key: 'pill', label: '丹药' },
    { key: 'talisman', label: '符箓' },
    { key: 'formation', label: '阵盘与反击' },
    { key: 'buff', label: 'Buff / Debuff' },
    { key: 'internal', label: '内功心法周天' },
    { key: 'feedback', label: '反馈与连携' },
  ];

  var TARGET_LABELS = {
    single: '单体敌方',
    twoEnemies: '主目标 + 传导次目标',
    chain: '主目标 + 折射连刺',
    allEnemies: '全敌阵大场面 + 次目标独立波及',
    self: '施法者自身',
    singleAlly: '友方单体',
    allAllies: '我方全体',
    randomAll: '敌我随机落雷',
  };

  var state = {
    mode: 'landscape',
    portraitFullscreen: false,
    formationSize: 3,
    pixelScale: 2,
    speed: 1,
    randomTarget: true,
    theme: 'dark',
    activeCategory: 'all',
    searchQuery: '',
    casterId: 'ally-0',
    targetId: 'enemy-0',
    secondaryIds: [],
    selectedEffectId: FX.effects[0] ? FX.effects[0].id : '',
    units: [],
    unitBuffs: Object.create(null), // unitId -> [{ id, name, key, kind, isGuiji, isStealth }]
    activeFormations: [], // [{ id, name, key }]
    logs: [],
  };

  var els = {
    app: document.getElementById('v2App'),
    arenaShell: document.getElementById('arenaShell'),
    vfxGround: document.getElementById('vfxGroundOverlay'),
    vfxSky: document.getElementById('vfxOverlay'),
    floatLayer: document.getElementById('floatLayer'),
    allyWrap: document.getElementById('allyUnitsContainer'),
    enemyWrap: document.getElementById('enemyUnitsContainer'),
    formationHud: document.getElementById('formationHud'),
    consoleTabs: document.getElementById('consoleTabs'),
    catalogGrid: document.getElementById('catalogGrid'),
    catalogSearch: document.getElementById('catalogSearch'),
    detailTag: document.getElementById('detailTag'),
    detailBody: document.getElementById('detailBody'),
    combatLog: document.getElementById('combatLog'),
    hudFps: document.getElementById('hudFps'),
    hudMs: document.getElementById('hudMs'),
    hudGrid: document.getElementById('hudGrid'),
    hudParticles: document.getElementById('hudParticles'),
    hudPersistent: document.getElementById('hudPersistent'),
    portraitHudMeta: document.getElementById('portraitHudMeta'),
    pfsDockStat: document.getElementById('pfsDockStat'),
    btnRandomTarget: document.getElementById('btnRandomTarget'),
    btnClearPersistent: document.getElementById('btnClearPersistent'),
    btnThemeToggle: document.getElementById('btnThemeToggle'),
    btnReset: document.getElementById('btnReset'),
    btnClearLog: document.getElementById('btnClearLog'),
    btnPortraitFullscreen: document.getElementById('btnPortraitFullscreen'),
    portraitFsDock: document.getElementById('portraitFsDock'),
    pfsCatRow: document.getElementById('pfsCatRow'),
    pfsSkillStrip: document.getElementById('pfsSkillStrip'),
    btnTogglePfsDock: document.getElementById('btnTogglePfsDock'),
    btnPfsSpeed: document.getElementById('btnPfsSpeed'),
    btnPfsClear: document.getElementById('btnPfsClear'),
  };

  var unitEls = Object.create(null);
  var unitAnimTimers = Object.create(null);

  var stage = new FX.PixelStage({
    shellEl: els.arenaShell,
    groundHost: els.vfxGround,
    skyHost: els.vfxSky,
    pixelScale: state.pixelScale,
    onHit: handleStageHit,
    onStats: renderMetrics,
  });

  function buildUnits(size) {
    var list = [];
    for (var i = 0; i < size; i++) {
      var a = ALLY_ROSTER[i];
      list.push({ id: a.id, side: 'ally', name: a.name, role: a.role, avatar: a.avatar, hp: a.maxHp, maxHp: a.maxHp, mp: a.maxMp, maxMp: a.maxMp });
    }
    for (var j = 0; j < size; j++) {
      var e = ENEMY_ROSTER[j];
      list.push({ id: e.id, side: 'enemy', name: e.name, role: e.role, avatar: e.avatar, hp: e.maxHp, maxHp: e.maxHp, mp: e.maxMp, maxMp: e.maxMp });
    }
    state.units = list;
    state.casterId = 'ally-0';
    state.targetId = 'enemy-0';
    state.secondaryIds = [];
    state.unitBuffs = Object.create(null);
    state.activeFormations = [];
  }

  function findUnit(id) {
    for (var i = 0; i < state.units.length; i++) {
      if (state.units[i].id === id) return state.units[i];
    }
    return null;
  }

  function addLog(text) {
    var now = new Date();
    var ts = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');
    state.logs.unshift({ ts: ts, text: text });
    if (state.logs.length > 60) state.logs.length = 60;
    renderLogs();
  }

  function renderLogs() {
    if (!els.combatLog) return;
    els.combatLog.innerHTML = '';
    for (var i = 0; i < state.logs.length; i++) {
      var row = document.createElement('div');
      row.className = 'log-item';
      row.innerHTML = '<span class="log-time">[' + state.logs[i].ts + ']</span>' + escapeHtml(state.logs[i].text);
      els.combatLog.appendChild(row);
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderUnits() {
    unitEls = Object.create(null);
    els.allyWrap.innerHTML = '';
    els.enemyWrap.innerHTML = '';
    var cls5 = state.formationSize >= 5 ? ' is-5v5' : '';
    els.allyWrap.className = 'arena-unit-list' + cls5;
    els.enemyWrap.className = 'arena-unit-list' + cls5;

    for (var i = 0; i < state.units.length; i++) {
      var u = state.units[i];
      var card = document.createElement('div');
      card.className = 'arena-unit is-' + u.side;
      card.dataset.unitId = u.id;
      var hpPct = Math.round((u.hp / u.maxHp) * 100);
      var mpPct = Math.round((u.mp / u.maxMp) * 100);
      card.innerHTML =
        '<span class="unit-role-badge is-caster-tag">攻</span>' +
        '<span class="unit-role-badge is-primary-tag">主</span>' +
        '<span class="unit-role-badge is-secondary-tag">次</span>' +
        '<div class="arena-unit-name">' + escapeHtml(u.name) + '</div>' +
        '<div class="arena-unit-role">' + escapeHtml(u.role) + '</div>' +
        '<div class="arena-unit-avatar"><img src="' + AVATAR_BASE + u.avatar + '" alt="' + escapeHtml(u.name) + '" /></div>' +
        '<div class="unit-bars">' +
        '  <div class="unit-bar-row"><div class="unit-bar-fill is-hp" style="width:' + hpPct + '%"></div><span class="unit-bar-text is-hp-txt">' + u.hp + '/' + u.maxHp + '</span></div>' +
        '  <div class="unit-bar-row"><div class="unit-bar-fill is-mp" style="width:' + mpPct + '%"></div><span class="unit-bar-text is-mp-txt">' + u.mp + '/' + u.maxMp + '</span></div>' +
        '</div>' +
        '<div class="unit-buffs"></div>';

      (function (unit) {
        card.addEventListener('click', function () {
          if (unit.side === 'ally') {
            state.casterId = unit.id;
          } else {
            state.targetId = unit.id;
            state.secondaryIds = [];
            if (state.randomTarget) setRandomTargetMode(false);
          }
          syncUnitDom();
        });
      })(u);

      unitEls[u.id] = card;
      if (u.side === 'ally') els.allyWrap.appendChild(card);
      else els.enemyWrap.appendChild(card);
    }
    syncUnitDom();
  }

  function syncUnitDom() {
    for (var i = 0; i < state.units.length; i++) {
      var u = state.units[i];
      var el = unitEls[u.id];
      if (!el) continue;
      el.classList.toggle('is-selected', u.id === state.casterId);
      el.classList.toggle('is-target', u.id === state.targetId);
      el.classList.toggle('is-secondary-target', state.secondaryIds.indexOf(u.id) !== -1);

      var buffs = state.unitBuffs[u.id] || [];
      var hasGuiji = false, hasStealth = false;
      var buffHost = el.querySelector('.unit-buffs');
      if (buffHost) {
        buffHost.innerHTML = '';
        for (var b = 0; b < buffs.length; b++) {
          var bf = buffs[b];
          if (bf.isGuiji) hasGuiji = true;
          if (bf.isStealth) hasStealth = true;
          var pill = document.createElement('span');
          pill.className = 'unit-buff-pill' + (bf.isGuiji ? ' is-guiji' : bf.kind === 'tribulation' ? ' is-tribulation' : bf.kind === 'debuff' ? ' is-debuff' : '');
          pill.textContent = bf.name;
          pill.title = '点击移除此常驻状态';
          (function (unitId, buffItem) {
            pill.addEventListener('click', function (ev) {
              ev.stopPropagation();
              removeUnitBuff(unitId, buffItem.key);
            });
          })(u.id, bf);
          buffHost.appendChild(pill);
        }
      }
      el.classList.toggle('is-guiji-frozen', hasGuiji);
      el.classList.toggle('is-stealthed', hasStealth);
    }
    renderFormationHud();
  }

  function renderFormationHud() {
    if (!els.formationHud) return;
    els.formationHud.innerHTML = '';
    for (var i = 0; i < state.activeFormations.length; i++) {
      var fm = state.activeFormations[i];
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'formation-pill';
      btn.textContent = '阵势：' + fm.name + ' ×';
      btn.title = '点击撤除此阵盘常驻效果';
      (function (item) {
        btn.addEventListener('click', function () {
          stage.removePersistent(item.key);
          state.activeFormations = state.activeFormations.filter(function (x) { return x.key !== item.key; });
          renderFormationHud();
          renderCatalog();
        });
      })(fm);
      els.formationHud.appendChild(btn);
    }
  }

  function removeUnitBuff(unitId, key) {
    stage.removePersistent(key);
    var arr = state.unitBuffs[unitId];
    if (arr) {
      state.unitBuffs[unitId] = arr.filter(function (x) { return x.key !== key; });
    }
    syncUnitDom();
    renderCatalog();
  }

  function clearAllPersistents() {
    stage.clearPersistents();
    state.unitBuffs = Object.create(null);
    state.activeFormations = [];
    for (var id in unitEls) {
      unitEls[id].classList.remove('is-defeated', 'is-guiji-frozen', 'is-stealthed');
    }
    syncUnitDom();
    renderCatalog();
    addLog('已清除场上全部常驻 Buff、地面阵盘与心法周天异象。');
  }

  function updateUnitBars(u) {
    var el = unitEls[u.id];
    if (!el) return;
    var hpFill = el.querySelector('.unit-bar-fill.is-hp');
    var hpTxt = el.querySelector('.is-hp-txt');
    if (hpFill) hpFill.style.width = Math.max(0, Math.min(100, (u.hp / u.maxHp) * 100)).toFixed(1) + '%';
    if (hpTxt) hpTxt.textContent = u.hp + '/' + u.maxHp;
  }

  function triggerUnitClass(unitId, cls, ms) {
    var el = unitEls[unitId];
    if (!el) return;
    var key = unitId + ':' + cls;
    if (unitAnimTimers[key]) clearTimeout(unitAnimTimers[key]);
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    unitAnimTimers[key] = setTimeout(function () {
      el.classList.remove(cls);
    }, ms);
  }

  function spawnFloatText(unitId, text, kind, badge) {
    var el = unitEls[unitId];
    if (!el || !els.floatLayer) return;
    var sr = els.arenaShell.getBoundingClientRect();
    var r = el.getBoundingClientRect();
    var x = r.left + r.width * 0.5 - sr.left + (Math.random() * 18 - 9);
    var y = r.top + r.height * 0.25 - sr.top + (Math.random() * 10 - 5);
    var div = document.createElement('div');
    div.className = 'v2-float-num is-' + (kind || 'damage');
    div.style.left = x.toFixed(0) + 'px';
    div.style.top = y.toFixed(0) + 'px';
    if (badge) {
      var b = document.createElement('span');
      b.className = 'v2-float-badge';
      b.textContent = badge;
      div.appendChild(b);
    }
    var val = document.createElement('span');
    val.textContent = text;
    div.appendChild(val);
    els.floatLayer.appendChild(div);
    setTimeout(function () {
      if (div.parentNode) div.parentNode.removeChild(div);
    }, 820);
  }

  function handleStageHit(info) {
    if (!info) return;
    if (info.casterAction && info.casterId) {
      triggerUnitClass(info.casterId, info.casterAction === 'cast' ? 'is-acting-cast' : 'is-acting-attack', 220);
    }
    var ids = info.targetIds || [];
    for (var i = 0; i < ids.length; i++) {
      var u = findUnit(ids[i]);
      if (!u) continue;
      if (info.damage) {
        u.hp = Math.max(Math.round(u.maxHp * 0.14), u.hp - info.damage);
        if (u.hp <= Math.round(u.maxHp * 0.15)) u.hp = u.maxHp;
        updateUnitBars(u);
        triggerUnitClass(u.id, 'is-hit-flash', 150);
        spawnFloatText(u.id, (info.crit ? '暴击 -' : '-') + info.damage, info.skin || (info.crit ? 'crit' : 'damage'), info.badge);
      } else if (info.heal) {
        u.hp = Math.min(u.maxHp, u.hp + info.heal);
        updateUnitBars(u);
        spawnFloatText(u.id, '+' + info.heal, 'heal', info.badge);
      } else if (info.shield) {
        spawnFloatText(u.id, '护盾 +' + info.shield, 'shield', info.badge);
      } else if (info.badge) {
        spawnFloatText(u.id, info.badge, info.skin || 'void');
      }
      if (info.defeatDemo) {
        triggerUnitClass(u.id, 'is-defeated', 1100);
      }
    }
  }

  function measureUnit(unitId) {
    var el = unitEls[unitId];
    if (!el) return null;
    var av = el.querySelector('.arena-unit-avatar') || el;
    var m = stage.measureEl(av);
    if (!m) return null;
    m.id = unitId;
    return m;
  }

  function measureSideBounds(side) {
    var list = state.units.filter(function (u) { return u.side === side; });
    var minX = Infinity, maxX = -Infinity, minHead = Infinity, maxFoot = -Infinity;
    for (var i = 0; i < list.length; i++) {
      var m = measureUnit(list[i].id);
      if (!m) continue;
      var hw = Math.max(12, m.w * 0.5);
      if (m.x - hw < minX) minX = m.x - hw;
      if (m.x + hw > maxX) maxX = m.x + hw;
      if (m.headY < minHead) minHead = m.headY;
      if (m.footY > maxFoot) maxFoot = m.footY;
    }
    if (!isFinite(minX)) return null;
    return {
      x: (minX + maxX) * 0.5,
      y: (minHead + maxFoot) * 0.5,
      headY: minHead,
      footY: maxFoot,
      halfW: Math.max(22, (maxX - minX) * 0.5),
      halfH: Math.max(24, (maxFoot - minHead) * 0.5),
      w: Math.max(44, maxX - minX),
      h: Math.max(48, maxFoot - minHead),
    };
  }

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function castEffect(fxDef) {
    if (!fxDef) return;
    state.selectedEffectId = fxDef.id;

    var allies = state.units.filter(function (u) { return u.side === 'ally'; });
    var enemies = state.units.filter(function (u) { return u.side === 'enemy'; });

    // 判断是否为敌方/劫云出招（如金丹渡劫五阶天雷、妖兽技、施向我方的渡劫负面 Buff）
    var enemyCasts = !!fxDef.casterIsEnemy;
    var casterSideList = enemyCasts ? enemies : allies;
    var oppSideList = enemyCasts ? allies : enemies;

    var casterUnit = enemyCasts
      ? (findUnit(state.targetId) || enemies[0])
      : (findUnit(state.casterId) || allies[0]);

    var mode = fxDef.targetMode || 'single';
    var primaryUnit = null;
    var secondaryUnits = [];

    if (mode === 'self') {
      primaryUnit = casterUnit;
    } else if (mode === 'singleAlly') {
      var poolA = casterSideList.filter(function (u) { return u.id !== casterUnit.id; });
      if (state.randomTarget && poolA.length) primaryUnit = pickRandom(poolA);
      else primaryUnit = poolA[0] || casterUnit;
    } else if (mode === 'allAllies') {
      primaryUnit = casterUnit;
      secondaryUnits = casterSideList.filter(function (u) { return u.id !== primaryUnit.id; });
    } else if (mode === 'randomAll') {
      var allPool = allies.concat(enemies);
      primaryUnit = state.randomTarget ? pickRandom(allPool) : (findUnit(state.targetId) || enemies[0]);
      secondaryUnits = allPool.filter(function (u) { return u.id !== primaryUnit.id; });
    } else {
      // 敌方目标（single / twoEnemies / chain / allEnemies）
      if (state.randomTarget && oppSideList.length) {
        primaryUnit = pickRandom(oppSideList);
      } else {
        primaryUnit = (!enemyCasts && findUnit(state.targetId)) || oppSideList[0];
      }
      if (!enemyCasts && primaryUnit) state.targetId = primaryUnit.id;
      var rest = oppSideList.filter(function (u) { return u.id !== primaryUnit.id; });
      if (mode === 'twoEnemies') {
        if (rest.length) secondaryUnits = [rest[0]];
      } else if (mode === 'chain') {
        secondaryUnits = rest.slice(0, 2);
      } else if (mode === 'allEnemies') {
        secondaryUnits = rest;
      }
    }

    state.secondaryIds = secondaryUnits.map(function (u) { return u.id; });
    if (!enemyCasts && casterUnit) state.casterId = casterUnit.id;
    syncUnitDom();

    var casterM = measureUnit(casterUnit.id);
    var primaryM = measureUnit(primaryUnit.id);
    var secondaryMs = secondaryUnits.map(function (u) { return measureUnit(u.id); }).filter(Boolean);
    var allyMs = allies.map(function (u) { return measureUnit(u.id); }).filter(Boolean);
    var enemyMs = enemies.map(function (u) { return measureUnit(u.id); }).filter(Boolean);

    // 1. 播放 <= 0.60s 瞬时爆发特效
    stage.spawn(fxDef, {
      caster: casterM,
      primaryTarget: primaryM,
      secondaryTargets: secondaryMs,
      targets: [primaryM].concat(secondaryMs),
      allies: allyMs,
      enemies: enemyMs,
      allyCenter: measureSideBounds('ally') || casterM,
      sideCenter: measureSideBounds(enemyCasts ? 'ally' : 'enemy') || primaryM,
      isPortrait: state.mode === 'portrait',
    });

    // 2. 若包含常驻循环态（Buff 挂身 / 阵盘大阵 / 心法周天），同步挂载或刷新常驻层
    if (typeof fxDef.createPersistent === 'function') {
      if (fxDef.persistentScope === 'formation') {
        var fKey = 'formation:ally';
        stage.clearPersistents('formation:');
        state.activeFormations = [{ id: fxDef.id, name: fxDef.name, key: fKey }];
        stage.setPersistent(fKey, fxDef, {
          side: 'ally',
          isPortrait: state.mode === 'portrait',
          resolveAnchor: function () { return measureSideBounds('ally'); },
        });
      } else if (fxDef.persistentScope === 'internal') {
        var iKey = 'internal:' + casterUnit.id;
        stage.setPersistent(iKey, fxDef, {
          targetId: casterUnit.id,
          side: casterUnit.side,
          isPortrait: state.mode === 'portrait',
          resolveAnchor: function () { return measureUnit(casterUnit.id); },
        });
        attachUnitBuffBadge(casterUnit.id, { id: fxDef.id, name: fxDef.name, key: iKey, kind: 'buff' });
      } else {
        // 挂身 Buff / Debuff（若附带 secondary 且标记 applyToAll，则全体挂；否则挂主目标）
        var hosts = fxDef.persistentAllTargets ? [primaryUnit].concat(secondaryUnits) : [primaryUnit];
        for (var h = 0; h < hosts.length; h++) {
          var hu = hosts[h];
          var bKey = 'buff:' + hu.id + ':' + fxDef.id;
          (function (hostId, keyStr) {
            stage.setPersistent(keyStr, fxDef, {
              targetId: hostId,
              side: hu.side,
              isPortrait: state.mode === 'portrait',
              resolveAnchor: function () { return measureUnit(hostId); },
            });
          })(hu.id, bKey);
          attachUnitBuffBadge(hu.id, {
            id: fxDef.id,
            name: fxDef.buffLabel || fxDef.name.replace(/^Buff·|^渡劫·/, ''),
            key: bKey,
            kind: fxDef.buffKind || (fxDef.category === 'tribulation' ? 'tribulation' : 'buff'),
            isGuiji: !!fxDef.isGuiji,
            isStealth: !!fxDef.isStealth,
          });
        }
      }
      syncUnitDom();
    }

    // 特殊联动：五阶寂灭黑雷落地同步给受击目标挂 3 秒「归寂」灰墨凝固
    if (fxDef.id === 'tribulation.jimie-heilei' && FX.byId['buff.guiji'] && primaryUnit) {
      var guijiDef = FX.byId['buff.guiji'];
      var gKey = 'buff:' + primaryUnit.id + ':buff.guiji';
      (function (pid, keyStr) {
        setTimeout(function () {
          stage.setPersistent(keyStr, guijiDef, {
            targetId: pid,
            side: primaryUnit.side,
            isPortrait: state.mode === 'portrait',
            resolveAnchor: function () { return measureUnit(pid); },
          });
          attachUnitBuffBadge(pid, { id: 'buff.guiji', name: '归寂(3s)', key: keyStr, kind: 'tribulation', isGuiji: true });
          syncUnitDom();
        }, Math.round(320 / state.speed));
      })(primaryUnit.id, gKey);
    }

    addLog(casterUnit.name + ' 施展【' + fxDef.name + '】→ 主目标：' + primaryUnit.name + (secondaryUnits.length ? '（波及 ' + secondaryUnits.length + ' 名次要目标）' : ''));
    renderInspector(fxDef);
    renderCatalog();
    renderPortraitDock();
  }

  function attachUnitBuffBadge(unitId, item) {
    if (!state.unitBuffs[unitId]) state.unitBuffs[unitId] = [];
    var arr = state.unitBuffs[unitId];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].key === item.key) {
        arr[i] = item;
        return;
      }
    }
    arr.push(item);
  }

  function getFilteredEffects(catKey, query) {
    var q = (query || '').trim().toLowerCase();
    return FX.effects.filter(function (fx) {
      if (fx.hiddenInGallery) return false;
      if (catKey && catKey !== 'all' && fx.category !== catKey) return false;
      if (!q) return true;
      return (
        fx.name.toLowerCase().indexOf(q) !== -1 ||
        fx.id.toLowerCase().indexOf(q) !== -1 ||
        (fx.subtitle && fx.subtitle.toLowerCase().indexOf(q) !== -1) ||
        (fx.desc && fx.desc.toLowerCase().indexOf(q) !== -1)
      );
    });
  }

  function renderTabs() {
    els.consoleTabs.innerHTML = '';
    for (var i = 0; i < CATEGORIES.length; i++) {
      var c = CATEGORIES[i];
      var cnt = getFilteredEffects(c.key, '').length;
      if (c.key !== 'all' && cnt === 0) continue;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'console-tab' + (state.activeCategory === c.key ? ' is-active' : '') + (c.highlight ? ' is-highlight' : '');
      btn.innerHTML = escapeHtml(c.label) + '<span class="tab-cnt">(' + cnt + ')</span>';
      (function (key) {
        btn.addEventListener('click', function () {
          state.activeCategory = key;
          renderTabs();
          renderCatalog();
        });
      })(c.key);
      els.consoleTabs.appendChild(btn);
    }
  }

  function isEffectPersistentOn(fx) {
    for (var i = 0; i < stage.persistents.length; i++) {
      if (stage.persistents[i].id === fx.id) return true;
    }
    return false;
  }

  function renderCatalog() {
    var list = getFilteredEffects(state.activeCategory, state.searchQuery);
    els.catalogGrid.innerHTML = '';
    for (var i = 0; i < list.length; i++) {
      var fx = list[i];
      var isPer = isEffectPersistentOn(fx);
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'catalog-card' + (fx.id === state.selectedEffectId ? ' is-selected' : '') + (isPer ? ' is-persistent-on' : '');
      card.style.setProperty('--card-accent', fx.accent || '#c9b46d');
      var hasDual = typeof fx.createPersistent === 'function';
      card.innerHTML =
        '<span class="catalog-glyph">' + escapeHtml(fx.glyph || fx.name.slice(0, 1)) + '</span>' +
        '<span class="catalog-info">' +
        '  <span class="catalog-title-row">' +
        '    <span class="catalog-name">' + escapeHtml(fx.name) + '</span>' +
        '    <span class="catalog-badge' + (hasDual ? ' is-dual' : '') + '">' + (isPer ? '常驻中' : hasDual ? '双态' : (fx.elementLabel || '特效')) + '</span>' +
        '  </span>' +
        '  <span class="catalog-sub">' + escapeHtml(fx.subtitle || fx.desc || '') + '</span>' +
        '</span>';
      (function (item) {
        card.addEventListener('click', function () { castEffect(item); });
      })(fx);
      els.catalogGrid.appendChild(card);
    }
  }

  function renderPortraitDock() {
    if (!els.pfsCatRow || !els.pfsSkillStrip) return;
    els.pfsCatRow.innerHTML = '';
    for (var i = 0; i < CATEGORIES.length; i++) {
      var c = CATEGORIES[i];
      var cnt = getFilteredEffects(c.key, '').length;
      if (c.key !== 'all' && cnt === 0) continue;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pfs-cat-btn' + (state.activeCategory === c.key ? ' is-active' : '');
      b.textContent = c.label;
      (function (k) {
        b.addEventListener('click', function () {
          state.activeCategory = k;
          renderTabs();
          renderCatalog();
          renderPortraitDock();
        });
      })(c.key);
      els.pfsCatRow.appendChild(b);
    }

    var list = getFilteredEffects(state.activeCategory, '');
    els.pfsSkillStrip.innerHTML = '';
    for (var j = 0; j < list.length; j++) {
      var fx = list[j];
      var sb = document.createElement('button');
      sb.type = 'button';
      sb.className = 'pfs-skill-btn' + (fx.id === state.selectedEffectId ? ' is-active' : '');
      sb.style.setProperty('--card-accent', fx.accent || '#c9b46d');
      sb.textContent = fx.name;
      (function (item) {
        sb.addEventListener('click', function () { castEffect(item); });
      })(fx);
      els.pfsSkillStrip.appendChild(sb);
    }
  }

  function renderInspector(fx) {
    if (!fx || !els.detailBody) return;
    els.detailTag.textContent = (fx.duration ? fx.duration.toFixed(2) + 's' : '0.58s') + (typeof fx.createPersistent === 'function' ? ' · 双态' : '');
    var tagsHtml = (fx.tags || []).map(function (t) { return '<span class="detail-tag">' + escapeHtml(t) + '</span>'; }).join('');
    var targetTxt = TARGET_LABELS[fx.targetMode] || fx.targetMode || '单体';
    var perOn = isEffectPersistentOn(fx);
    els.detailBody.innerHTML =
      '<div class="detail-title">' + escapeHtml(fx.name) + ' <span style="font-size:11px;font-weight:400;color:var(--text-dim)">' + escapeHtml(fx.subtitle || '') + '</span></div>' +
      '<div class="detail-id">' + escapeHtml(fx.id) + '</div>' +
      '<div class="detail-meta-grid">' +
      '  <div>五行：<strong>' + escapeHtml(fx.elementLabel || '无极') + '</strong></div>' +
      '  <div>时长：<strong>' + (fx.duration || 0.58).toFixed(2) + 's</strong></div>' +
      '  <div style="grid-column:1 / -1">目标：<strong>' + escapeHtml(targetTxt) + '</strong></div>' +
      '</div>' +
      '<div>' + escapeHtml(fx.desc || '') + '</div>' +
      '<div class="detail-tags">' + tagsHtml + '</div>' +
      '<div class="detail-actions">' +
      '  <button type="button" class="btn-ctl is-active" id="btnReplayCurrent">再次演武</button>' +
      (perOn ? '<button type="button" class="btn-ctl is-danger" id="btnRemoveCurrentPer">撤除常驻</button>' : '') +
      '</div>';

    var btnReplay = document.getElementById('btnReplayCurrent');
    if (btnReplay) btnReplay.addEventListener('click', function () { castEffect(fx); });
    var btnRem = document.getElementById('btnRemoveCurrentPer');
    if (btnRem) {
      btnRem.addEventListener('click', function () {
        for (var i = stage.persistents.length - 1; i >= 0; i--) {
          if (stage.persistents[i].id === fx.id) {
            var k = stage.persistents[i].key;
            stage.removePersistent(k);
            state.activeFormations = state.activeFormations.filter(function (x) { return x.key !== k; });
            for (var uid in state.unitBuffs) {
              state.unitBuffs[uid] = state.unitBuffs[uid].filter(function (x) { return x.key !== k; });
            }
          }
        }
        syncUnitDom();
        renderCatalog();
        renderInspector(fx);
      });
    }
  }

  function renderMetrics(m) {
    var totalMs = (m.simMs + m.renderMs).toFixed(2);
    if (m.idle) {
      els.hudFps.textContent = '休眠 0% CPU';
      els.hudFps.classList.remove('is-hot');
      els.hudMs.textContent = '0.0 ms';
    } else {
      els.hudFps.textContent = (m.fps || 60) + ' FPS';
      els.hudFps.classList.add('is-hot');
      els.hudMs.textContent = totalMs + ' ms';
    }
    els.hudGrid.textContent = m.w + '×' + m.h + ' px';
    els.hudParticles.textContent = '粒子 ' + m.particleCount;
    els.hudPersistent.textContent = '常驻 ' + (m.persistentCount || 0);
    if (els.portraitHudMeta) {
      els.portraitHudMeta.textContent = (m.idle ? '休眠' : (m.fps || 60) + ' FPS · ' + totalMs + 'ms') + ' · ' + m.w + '×' + m.h;
    }
    if (els.pfsDockStat) {
      els.pfsDockStat.textContent = '竖屏全屏 · ' + (m.idle ? '休眠 0% CPU' : (m.fps || 60) + ' FPS · ' + totalMs + 'ms · 粒子 ' + m.particleCount);
    }
  }

  function setMode(mode) {
    state.mode = mode;
    if (mode !== 'portrait') setPortraitFullscreen(false);
    els.app.dataset.mode = mode;
    document.querySelectorAll('[data-mode-btn]').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.modeBtn === mode);
    });
    setTimeout(function () { stage.resize(); }, 20);
  }

  function setPortraitFullscreen(enabled) {
    state.portraitFullscreen = !!enabled && state.mode === 'portrait';
    els.app.classList.toggle('is-portrait-fullscreen', state.portraitFullscreen);
    if (state.portraitFullscreen) renderPortraitDock();
    setTimeout(function () { stage.resize(); }, 20);
  }

  function setRandomTargetMode(enabled) {
    state.randomTarget = !!enabled;
    els.btnRandomTarget.classList.toggle('is-active', state.randomTarget);
    els.btnRandomTarget.textContent = state.randomTarget ? '目标：随机主目标' : '目标：手动锁定';
  }

  function setSpeed(sp) {
    state.speed = sp;
    stage.setTimeScale(sp);
    document.querySelectorAll('[data-speed-btn]').forEach(function (b) {
      b.classList.toggle('is-active', Number(b.dataset.speedBtn) === sp);
    });
    if (els.btnPfsSpeed) els.btnPfsSpeed.textContent = sp + 'x';
  }

  function bindEvents() {
    document.querySelectorAll('[data-mode-btn]').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.modeBtn); });
    });
    document.querySelectorAll('[data-size-btn]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.formationSize = Number(b.dataset.sizeBtn);
        document.querySelectorAll('[data-size-btn]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        stage.clear();
        buildUnits(state.formationSize);
        renderUnits();
        setTimeout(function () { stage.resize(); }, 20);
      });
    });
    document.querySelectorAll('[data-scale-btn]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.pixelScale = Number(b.dataset.scaleBtn);
        document.querySelectorAll('[data-scale-btn]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        stage.setPixelScale(state.pixelScale);
      });
    });
    document.querySelectorAll('[data-speed-btn]').forEach(function (b) {
      b.addEventListener('click', function () { setSpeed(Number(b.dataset.speedBtn)); });
    });

    els.btnRandomTarget.addEventListener('click', function () { setRandomTargetMode(!state.randomTarget); });
    els.btnClearPersistent.addEventListener('click', clearAllPersistents);
    els.btnThemeToggle.addEventListener('click', function () {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = state.theme;
      els.btnThemeToggle.textContent = state.theme === 'dark' ? '亮色' : '暗色';
    });
    els.btnReset.addEventListener('click', function () {
      stage.clear();
      buildUnits(state.formationSize);
      renderUnits();
      renderCatalog();
      addLog('战局已重置，气血灵力与常驻态已清空。');
    });
    els.btnClearLog.addEventListener('click', function () {
      state.logs = [];
      renderLogs();
    });
    els.catalogSearch.addEventListener('input', function () {
      state.searchQuery = els.catalogSearch.value;
      renderCatalog();
    });
    els.btnPortraitFullscreen.addEventListener('click', function () {
      setPortraitFullscreen(!state.portraitFullscreen);
    });
    els.btnTogglePfsDock.addEventListener('click', function () {
      var c = els.portraitFsDock.classList.toggle('is-collapsed');
      els.btnTogglePfsDock.textContent = c ? '展开招式' : '收起招式';
      setTimeout(function () { stage.resize(); }, 20);
    });
    els.btnPfsSpeed.addEventListener('click', function () { setSpeed(state.speed === 1 ? 0.45 : 1); });
    els.btnPfsClear.addEventListener('click', clearAllPersistents);

    document.addEventListener('keydown', function (ev) {
      if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return;
      if (ev.key === 'Escape' && state.portraitFullscreen) {
        setPortraitFullscreen(false);
        return;
      }
      var list = getFilteredEffects(state.activeCategory, state.searchQuery);
      var k = ev.key === '0' ? 9 : Number(ev.key) - 1;
      if (!isNaN(k) && k >= 0 && k < list.length) {
        castEffect(list[k]);
      }
    });
  }

  buildUnits(state.formationSize);
  renderUnits();
  renderTabs();
  renderCatalog();
  renderPortraitDock();
  if (FX.effects[0]) renderInspector(FX.effects[0]);
  addLog('战斗演武画廊 V2 (PixelFX) 已就绪，当前已装载 ' + FX.effects.length + ' 项战斗特效。');
  bindEvents();

  global.DaoHuaV2App = { stage: stage, state: state, castEffect: castEffect, clearAllPersistents: clearAllPersistents };
})(window);
