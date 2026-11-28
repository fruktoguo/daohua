import { applyAction, BOARD, BRANCHES, chooseAction, createGame, legalActions, MAX_ROUNDS, OUTER_SIZE, rentAt, routePlans, START_BONUS } from './engine.mjs';
import { clamp, localDelta, mountCamera } from './camera.mjs';
import { EVENT, EXPENSE, GOLD, INCOME, mountEventScene, settlementCue } from './event-scene.mjs';
import { mountMapInfo } from './map-info.mjs';
import { buildingArt, landmarkArt, terrainArt } from './map-art.mjs';
import { createTerrain, pointList, roadSegment, traceRoads } from './terrain.mjs';

export const game = {
  title: '大富翁',
  modeLabel: '难度',
  options: [{ value: 'easy', label: '简单' }, { value: 'normal', label: '普通' }, { value: 'hard', label: '困难' }],
  defaultMode: 'normal',
};

const SEAT_COLORS = ['#f5ca75', '#5de3c7', '#a8bdf8', '#f09ab4'];
const GROUP_COLORS = ['#c58c60', '#b1db82', '#e7916a', '#61c6ab', '#be9edc', '#ed777e', '#d7bd68', '#83b7ea', '#b0a762', '#c99ed0'];
const DOTS = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const DIE_AXES = [[0, 0], [0, 0], [0, 90], [90, 0], [-90, 0], [0, -90], [0, 180]];
const terrain = createTerrain();
const groundArt = terrainArt(terrain);

const diePose = (pitch, yaw, twist = 0, x = 0, y = 0, size = 1) =>
  `translate3d(${x}px, ${y}px, calc(0px - var(--monopoly-die-depth))) scale(${size}) rotateZ(${twist}deg) rotateX(${pitch}deg) rotateY(${yaw}deg)`;
const pawnPose = (x, y, stretchX = 1, stretchY = 1, tilt = 0) =>
  `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) rotate(${tilt}deg) scale(${stretchX}, ${stretchY})`;

function mountFlash(host) {
  const flash = document.createElement('span');
  flash.className = 'monopoly-flash';
  flash.setAttribute('aria-hidden', 'true');
  host.append(flash);
  return flash;
}

async function light(fx, flash, { kind, color, duration, delay = 0, mark = '' }) {
  flash.dataset.effect = kind;
  flash.textContent = mark;
  flash.style.setProperty('--monopoly-flash', color);
  try {
    await fx.animate(flash, [
      { transform: 'scale(.72)', opacity: 0 },
      { transform: 'scale(1.02)', opacity: 1, offset: .23 },
      { transform: 'scale(1)', opacity: .86, offset: .52 },
      { transform: 'scale(1.09)', opacity: 0 },
    ], { duration, delay });
  } finally {
    delete flash.dataset.effect;
    flash.textContent = '';
  }
}

function chipRect([x, y]) {
  return { left: x - 11, top: y - 11, width: 22, height: 22 };
}

function midpoint(node) {
  const { left, top, width, height } = node.getBoundingClientRect();
  return [left + width / 2, top + height / 2];
}

function pawnPoint(tile, seat, alone) {
  const { site: [x, y], core: [rx, ry] } = terrain.parcels[tile];
  return [
    x + rx * (alone ? .72 : .38 + seat % 2 * .8),
    y + ry * (alone ? .43 : -.11 + Math.floor(seat / 2) * .78),
  ];
}

function placeShape(cell, { site: [x, y], box: [left, top, width, height], local }) {
  const px = 100 * (x - left) / width, py = 100 * (y - top) / height;
  Object.assign(cell.style, { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` });
  cell.style.setProperty('--plot-x', `${px}%`);
  cell.style.setProperty('--plot-y', `${py}%`);
  // 局部坐标还原本地界形状，地图整体的等比镜头只在父节点应用。
  cell.style.clipPath = `polygon(${local.map(([px, py]) => `${px.toFixed(3)}% ${py.toFixed(3)}%`).join(',')})`;
  return [px, py];
}

function cellValue(tile) {
  if (tile.kind === 'property') return `${tile.price}`;
  if (tile.kind === 'tax') return `−${tile.amount}`;
  if (tile.kind === 'start') return `+${START_BONUS}`;
  if (tile.kind === 'guild' || tile.kind === 'bank') return '+';
  return '';
}

function facilityInfo(tile) {
  switch (tile.kind) {
    case 'start': return ['路标', `过起点 ${cellValue(tile)}`, [['经过', cellValue(tile)]]];
    case 'tax': return ['税关', `停留 ${cellValue(tile)}`, [['停留', cellValue(tile)]]];
    case 'rest': return ['驿亭', '歇息', []];
    case 'event': return ['机缘', '抽机缘', [['停留', '抽取一次']]];
    case 'guild': return ['商会', '地契分红 +35～110', [['分红', '+35～110']]];
    case 'bank': return ['钱庄', '现金不足 300 · 最多 +100', [['现金', '＜300'], ['补助', '最多 +100']]];
  }
}

export function turnControls(state, selected, moving) {
  const phaseActions = moving ? [] : legalActions(state);
  const humanActions = state.seat === 0 ? phaseActions : [];
  return {
    phaseActions,
    enabled: humanActions.filter(action => action.type !== 'upgrade' || action.tile === selected),
    upgradeable: humanActions.flatMap(action => action.type === 'upgrade' ? [action.tile] : []),
  };
}

function setActionTarget(button, verb, tile, amount) {
  const [label, cost] = button.children;
  label.textContent = tile ? `${verb} ${tile.name}` : verb;
  cost.textContent = tile ? `−${amount}` : '';
  cost.hidden = !tile;
  if (tile) button.setAttribute('aria-label', `${label.textContent}，花费 ${amount}`);
  else button.removeAttribute('aria-label');
}

export function mountGame(ui, mode) {
  const state = createGame();
  const root = document.createElement('section');
  root.className = 'monopoly-table';
  root.innerHTML = `
    <div class="monopoly-seats" aria-label="玩家"></div>
    <div class="monopoly-board" data-e2e="monopoly-board" role="group" aria-label="地产棋盘">
      <div class="monopoly-camera">
        <div class="monopoly-map">
          <svg class="monopoly-terrain" viewBox="0 0 100 100" aria-hidden="true">${groundArt}</svg>
          <svg class="monopoly-trails" viewBox="0 0 100 100" aria-hidden="true">
            <polyline class="monopoly-trail-outer"/><polyline class="monopoly-trail-inner"/>
          </svg>
          <div class="monopoly-pieces" aria-hidden="true"></div>
        </div>
      </div>
      <div class="monopoly-map-tools" role="group" aria-label="地图视角">
        <button type="button" aria-label="放大地图" data-e2e="zoom-in">+</button>
        <button type="button" aria-label="恢复地图全览" data-e2e="zoom-home">100%</button>
        <button type="button" aria-label="缩小地图" data-e2e="zoom-out">−</button>
      </div>
    </div>
    <div class="monopoly-hub">
        <div class="monopoly-round">
          <span class="monopoly-counter" data-e2e="monopoly-round"></span>
          <span class="monopoly-dice" data-e2e="monopoly-dice" role="img"></span>
          <span class="monopoly-steps" hidden></span>
        </div>
        <div class="monopoly-deed" id="monopoly-detail" data-e2e="monopoly-detail">
          <strong class="monopoly-deed-name"></strong>
          <span class="monopoly-deed-meta"></span>
        </div>
        <div class="monopoly-log" data-e2e="monopoly-log" role="status"></div>
        <div class="monopoly-actions" role="group" aria-label="回合操作" tabindex="-1">
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="roll">掷骰</button>
          <button type="button" class="monopoly-action monopoly-route" data-e2e="route-outer" data-lane="outer" hidden><span></span><span class="monopoly-route-to"><span></span><span class="monopoly-action-cost" hidden></span></span></button>
          <button type="button" class="monopoly-action monopoly-route" data-e2e="route-inner" data-lane="inner" hidden><span></span><span class="monopoly-route-to"><span></span><span class="monopoly-action-cost" hidden></span></span></button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="buy"><span>买地</span><span class="monopoly-action-cost" hidden></span></button>
          <button type="button" class="monopoly-action" data-e2e="pass">略过</button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="upgrade"><span>升级</span><span class="monopoly-action-cost" hidden></span></button>
          <button type="button" class="monopoly-action" data-e2e="end">结束回合</button>
        </div>
    </div>`;
  const find = selector => root.querySelector(selector);
  const seats = find('.monopoly-seats');
  const viewport = find('.monopoly-camera');
  const map = find('.monopoly-map');
  const pieces = find('.monopoly-pieces');
  const trails = [...find('.monopoly-trails').children];
  const counter = find('.monopoly-counter');
  const dice = find('.monopoly-dice');
  const stepsLabel = find('.monopoly-steps');
  const deedName = find('.monopoly-deed-name');
  const deedMeta = find('.monopoly-deed-meta');
  const log = find('.monopoly-log');
  const actionRow = find('.monopoly-actions');
  const actions = [...actionRow.children];
  const buyButton = actions.find(button => button.dataset.e2e === 'buy');
  const upgradeButton = actions.find(button => button.dataset.e2e === 'upgrade');
  const seatName = seat => ui.players[seat].name;
  const diceCubes = [0, 1].map(index => {
    const die = document.createElement('span');
    die.className = 'monopoly-die';
    die.dataset.die = index;
    const cube = document.createElement('span');
    cube.className = 'monopoly-die-cube';
    for (let value = 1; value <= 6; value += 1) {
      const face = document.createElement('span');
      const [pitch, yaw] = DIE_AXES[value];
      face.className = 'monopoly-die-face';
      face.dataset.face = value;
      face.style.transform = `rotateX(${pitch}deg) rotateY(${yaw}deg) translateZ(var(--monopoly-die-depth))`;
      for (const dot of DOTS[value]) {
        const pip = document.createElement('i');
        pip.className = 'monopoly-pip';
        pip.style.gridArea = `${Math.floor(dot / 3) + 1} / ${dot % 3 + 1}`;
        face.append(pip);
      }
      cube.append(face);
    }
    die.append(cube);
    dice.append(die);
    return { die, cube };
  });

  const badges = ui.players.map((player, seat) => {
    const badge = document.createElement('div');
    badge.className = 'monopoly-seat';
    badge.dataset.e2e = 'monopoly-seat';
    badge.dataset.seat = seat;
    badge.style.setProperty('--monopoly-player', SEAT_COLORS[seat]);
    badge.innerHTML = `<span class="monopoly-avatar"></span><div class="monopoly-seat-ledger"><b class="monopoly-seat-name"></b><span class="monopoly-cash"></span></div><span class="monopoly-holdings"></span>`;
    if (player.src) {
      const avatar = document.createElement('img');
      avatar.src = player.src;
      avatar.alt = '';
      badge.firstElementChild.append(avatar);
    }
    badge.querySelector('.monopoly-seat-name').textContent = player.name;
    seats.append(badge);
    return { badge, cash: badge.querySelector('.monopoly-cash'), holdings: badge.querySelector('.monopoly-holdings'), flash: mountFlash(badge) };
  });
  const pawns = ui.players.map((player, seat) => {
    const pawn = document.createElement('img');
    pawn.className = 'monopoly-pawn';
    pawn.dataset.e2e = 'monopoly-pawn';
    pawn.dataset.seat = seat;
    pawn.style.setProperty('--monopoly-player', SEAT_COLORS[seat]);
    pawn.src = player.src;
    pawn.alt = '';
    pawn.draggable = false;
    pieces.append(pawn);
    return pawn;
  });

  let inspected;
  let landed = 0;
  let timer;
  let moving = false;
  let closed = false;
  let resultShown = false;
  const selectedTile = () => inspected ?? landed;
  const inactive = () => closed || ui.motion.disposed;
  const mapItems = new Map();
  const standsAlone = (seat, tile) => state.players.every((player, other) =>
    seat === other || player.bankrupt || player.position !== tile);
  function setPawn(seat, tile) {
    const pawn = pawns[seat];
    const alone = standsAlone(seat, tile);
    const [x, y] = pawnPoint(tile, seat, alone);
    const [rx, ry] = terrain.parcels[tile].core;
    pawn.toggleAttribute('data-alone', alone);
    pawn.dataset.tile = tile;
    pawn.style.left = `${x}%`;
    pawn.style.top = `${y}%`;
    pawn.style.setProperty('--pawn-rx', rx / 100);
    pawn.style.setProperty('--pawn-ry', ry / 100);
  }

  const cells = BOARD.map((tile, index) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'monopoly-tile';
    cell.dataset.mapInfo = '';
    cell.dataset.e2e = 'monopoly-tile';
    cell.dataset.tile = index;
    cell.dataset.kind = tile.kind;
    cell.toggleAttribute('data-inner', index >= OUTER_SIZE);
    cell.toggleAttribute('data-junction', BRANCHES.some(branch => branch.entry === index));
    cell.setAttribute('aria-controls', 'monopoly-detail');
    const parcel = terrain.parcels[index];
    const [px, py] = placeShape(cell, parcel);
    cell.style.setProperty('--plot-rx', parcel.core[0] / 100);
    cell.style.setProperty('--plot-ry', parcel.core[1] / 100);
    if (tile.kind === 'property') {
      cell.style.setProperty('--monopoly-group', GROUP_COLORS[tile.group]);
      cell.dataset.level = 0;
    }
    const boundary = pointList(parcel.local);
    const inner = pointList(parcel.local.map(([x, y]) => [px + (x - px) * .77, py + (y - py) * .77]));
    cell.innerHTML = `<svg class="monopoly-parcel" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon class="monopoly-land" points="${boundary}"/>
        ${tile.kind === 'property' ? `<polygon class="monopoly-claim-shadow" points="${boundary}"/><polygon class="monopoly-claim" points="${boundary}"/>` : ''}
        <polygon class="monopoly-edge" points="${inner}"/>
      </svg><span class="monopoly-marker"><span class="monopoly-tile-name">${tile.name}</span><span class="monopoly-model">${buildingArt(tile, 0)}</span><span class="monopoly-tile-value">${cellValue(tile)}</span><span class="monopoly-tile-cues" aria-hidden="true"></span></span>`;
    cell.addEventListener('click', () => {
      if (inactive()) return;
      inspected = index;
      renderDetail();
      renderControls();
    });
    map.append(cell);
    const scenery = terrain.scenery.landmarks.find(landmark => landmark.nearby.includes(index));
    const view = { cell, site: parcel.site, nearby: scenery?.name,
      model: cell.querySelector('.monopoly-model'), flash: mountFlash(cell) };
    mapItems.set(cell, view);
    return view;
  });
  for (const landmark of terrain.scenery.landmarks) {
    const { site, kind, name, badge, nearby } = landmark;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'monopoly-feature';
    button.dataset.mapInfo = '';
    button.dataset.feature = kind;
    button.setAttribute('aria-label', `${name} · ${badge}`);
    placeShape(button, landmark);
    button.innerHTML = `<span class="monopoly-pin">${landmarkArt(kind)}</span>`;
    map.append(button);
    mapItems.set(button, { site, info: { name, kind: badge, tone: kind === 'lake' || kind === 'river' ? INCOME : GOLD,
      rows: [['邻近', nearby.map(index => BOARD[index].name).join(' · ')]] } });
  }
  ui.field.append(root);
  const eventScene = mountEventScene(ui.field, viewport);
  const mapInfo = mountMapInfo(ui.field, viewport, node => mapItems.get(node).info, node => camera.reveal(mapItems.get(node).site));
  const camera = mountCamera(viewport, map, find('.monopoly-map-tools'), {
    changing() { mapInfo.hide(); ui.motion.cancel(); },
    beginGesture() { mapInfo.hide(); },
  });

  function setDie(index, value) {
    const { die, cube } = diceCubes[index];
    const [pitch, yaw] = DIE_AXES[value];
    cube.style.transform = diePose(-pitch, -yaw);
    if (value) die.dataset.value = value;
    else delete die.dataset.value;
    die.removeAttribute('data-rolling');
  }

  function renderDice() {
    const values = state.dice ?? [0, 0];
    values.forEach((value, index) => setDie(index, value));
    dice.setAttribute('aria-label', state.dice ? `骰子 ${values.join(' 点、')} 点` : '尚未掷骰');
  }

  function renderDetail() {
    const selected = selectedTile();
    deedName.textContent = BOARD[selected].name;
    // 引擎先推进、动画后结算；查阅地契始终读取与棋盘和现金同步的已显示内容。
    deedMeta.textContent = cells[selected].detail;
    cells.forEach(({ cell }, index) => cell.setAttribute('aria-pressed', String(index === selected)));
  }

  function renderRoutes(plans) {
    stepsLabel.hidden = !plans.length;
    stepsLabel.textContent = plans.length ? `余 ${state.stepsLeft} 格` : '';
    trails.forEach((trail, option) => {
      const plan = plans[option];
      trail.setAttribute('points', plan ? pointList(traceRoads(terrain, [state.players[state.seat].position, ...plan.path])) : '');
    });
    cells.forEach(({ cell }, index) => {
      const plan = plans.findIndex(candidate => candidate.to === index);
      if (plan < 0) delete cell.dataset.routeEnd;
      else cell.dataset.routeEnd = plan ? 'inner' : 'outer';
    });
  }

  function renderControls() {
    const { phaseActions, enabled, upgradeable } = turnControls(state, selectedTile(), moving);
    const plans = moving ? [] : routePlans(state);
    const actionFor = button => button.dataset.lane
      ? plans[button.dataset.lane === 'inner' ? 1 : 0]?.action
      : { type: button.dataset.e2e };
    actionRow.setAttribute('aria-busy', String(moving));
    for (const button of actions) {
      const target = actionFor(button);
      button.disabled = !enabled.some(action => action.type === target?.type && (!button.dataset.lane || action.tile === target.tile));
      // 动画期间只锁住现有按钮，不提前显示下一阶段（例如掷骰尚未落格时的买地）。
      if (!moving) button.hidden = !phaseActions.some(action => action.type === target?.type);
    }
    if (!moving) {
      renderRoutes(plans);
      for (const [index, plan] of plans.entries()) {
        const button = actions.find(node => node.dataset.lane === (index ? 'inner' : 'outer'));
        const [label, to] = button.children;
        button.dataset.tile = plan.action.tile;
        label.textContent = plan.name;
        const destination = BOARD[plan.to];
        const [name, cost] = to.children;
        name.textContent = destination.name;
        cost.textContent = ` ${cellValue(destination)}`;
        cost.hidden = destination.kind !== 'tax';
      }
      const purchase = state.phase === 'purchase' ? BOARD[state.players[state.seat].position] : undefined;
      setActionTarget(buyButton, '买地', purchase, purchase?.price);
      const upgrade = enabled.find(action => action.type === 'upgrade');
      const tile = upgrade && BOARD[upgrade.tile];
      setActionTarget(upgradeButton, '升级', tile, tile?.build);
    }
    cells.forEach(({ cell, detail }, index) => {
      const available = upgradeable.includes(index);
      cell.toggleAttribute('data-upgradeable', available);
      cell.setAttribute('aria-label', `${BOARD[index].name} · ${detail}${available ? ' · 可升级' : ''}`);
    });
  }

  function render() {
    root.dataset.phase = state.phase;
    counter.textContent = `第 ${state.round}/${MAX_ROUNDS} 轮`;
    renderDice();
    const holdings = [0, 0, 0, 0];
    cells.forEach((view, index) => {
      const { cell, model } = view;
      const deed = state.deeds[index];
      const tile = BOARD[index];
      const atJunction = landed === index && state.phase === 'route';
      cell.toggleAttribute('data-junction-waiting', atJunction);
      cell.toggleAttribute('data-landed', landed === index && !atJunction);
      if (landed === index) cell.setAttribute('aria-current', 'location');
      else cell.removeAttribute('aria-current');
      if (deed) {
        if (deed.owner === null) {
          delete cell.dataset.owner;
          cell.style.removeProperty('--monopoly-owner');
        } else {
          holdings[deed.owner] += 1;
          cell.dataset.owner = deed.owner;
          cell.style.setProperty('--monopoly-owner', SEAT_COLORS[deed.owner]);
        }
        if (cell.dataset.level !== String(deed.level)) {
          cell.dataset.level = deed.level;
          model.innerHTML = buildingArt(tile, deed.level);
        }
        const rent = rentAt(state, index);
        const owner = deed.owner === null ? '无主' : seatName(deed.owner);
        view.detail = `地价 ${tile.price} · 租金 ${rent} · ${owner}${deed.owner === null ? '' : ` ${deed.level} 级`}`;
        view.info = { name: tile.name, kind: owner, tone: SEAT_COLORS[deed.owner] ?? GOLD, nearby: view.nearby,
          rows: [['地价', tile.price], ['租金', rent], ['等级', deed.level], ['升级', tile.build]] };
      } else {
        const [kind, detail, rows] = facilityInfo(tile);
        view.detail = detail;
        view.info = { name: tile.name, kind, tone: GOLD, nearby: view.nearby, rows };
      }
    });
    state.players.forEach((player, seat) => {
      const { badge, cash, holdings: deedCount } = badges[seat];
      const active = seat === state.seat && !state.result;
      badge.toggleAttribute('data-active', active);
      badge.toggleAttribute('data-bankrupt', player.bankrupt);
      cash.textContent = player.bankrupt ? '破产' : `${player.cash}`;
      cash.title = player.bankrupt ? '破产' : `现金 ${player.cash}`;
      deedCount.textContent = `地 ${holdings[seat]}`;
      pawns[seat].toggleAttribute('data-active', active);
      pawns[seat].hidden = player.bankrupt;
      setPawn(seat, player.position);
    });
    renderDetail();
    renderControls();
    mapInfo.update();
    if (!state.result) {
      const phase = { roll: '待掷骰', route: '选路线', purchase: '看地契', manage: '待结束' }[state.phase];
      ui.setStatus(`${seatName(state.seat)} · ${phase}`);
    }
  }

  function writeLog(entries) {
    log.replaceChildren(...entries.map(([label, value]) => {
      const row = document.createElement('span');
      row.className = 'monopoly-log-entry';
      const caption = document.createElement('span');
      caption.textContent = label;
      row.append(caption);
      if (value) {
        const amount = document.createElement('b');
        amount.textContent = value;
        row.append(' ', amount);
      }
      return row;
    }));
    log.title = entries.map(entry => entry.join(' ')).join(' · ');
  }

  const effectTile = (effect, move) => effect.type === 'start' ? 0 : effect.tile ?? move.to;

  function showEffects(effects, move, pass, arrivalNote) {
    const main = effects.filter(effect => effect.type !== 'move');
    const rows = main.map(effect => {
      const player = seatName(effect.seat);
      if (effect.type === 'bankruptcy') return [`破产 · ${player}`];
      const cue = settlementCue(effect, BOARD[effectTile(effect, move)], seatName);
      return [effect.type === 'rent' ? cue.label : `${cue.label} · ${player}`, cue.result];
    });
    const note = pass || arrivalNote;
    if (note) rows.push([`${note.title} · ${BOARD[note.tile].name}`]);
    if (!rows.length && move) rows.push([`${seatName(move.seat)} · ${BOARD[move.to].name}`]);
    if (rows.length) writeLog(rows);
    if (main.length) ui.play(main.some(effect => effect.type === 'buy') ? 'deal' : 'score');
  }

  async function tumbleDice(fx, previous, values, pace) {
    const table = root.getBoundingClientRect();
    await Promise.all(diceCubes.map(async ({ die, cube }, index) => {
      if (index) await fx.wait(84 * pace);
      if (fx.cancelled) return;
      die.setAttribute('data-rolling', '');
      const slot = die.getBoundingClientRect();
      // 骰体旋转会超出静止槽，按对局外沿给立体骰角和阴影留余量。
      const gutter = 3 + slot.width * .65;
      const toss = (pitch, yaw, twist, x, y, scale) => diePose(pitch, yaw, twist,
        clamp(x, table.left - slot.left + gutter, table.right - slot.right - gutter),
        clamp(y, table.top - slot.top + gutter, table.bottom - slot.bottom - gutter), scale);
      const direction = index ? -1 : 1;
      const [pitch, yaw] = DIE_AXES[previous?.[index] ?? 0];
      const [targetPitch, targetYaw] = DIE_AXES[values[index]];
      const endPitch = 720 * direction - targetPitch, endYaw = 720 * direction - targetYaw;
      await fx.animate(cube, [
        { transform: diePose(-pitch, -yaw), offset: 0 },
        { transform: toss(-pitch + 156 * direction, -yaw + 118 * direction, 25 * direction, index ? 14 : -6, -31, 1.16), offset: .29 },
        { transform: toss(endPitch - 175 * direction, endYaw - 144 * direction, -17 * direction, index ? 18 : -8, -19, 1.22), offset: .64 },
        { transform: toss(endPitch + 12 * direction, endYaw - 14 * direction, 7 * direction, -3 * direction, 4, .93), offset: .88 },
        { transform: diePose(endPitch, endYaw), offset: 1 },
      ], { duration: (index ? 505 : 440) * pace, easing: 'ease-out' });
      if (!fx.cancelled) setDie(index, values[index]);
    }));
    if (!fx.cancelled) renderDice();
  }

  function visibleLot(frame, tile) {
    const cameraFrame = camera.frame();
    const point = cameraFrame.screen(cells[tile].site);
    return frame.visible(point) && cameraFrame.visible(point) ? point : undefined;
  }

  async function animateNote(fx, cue, tile, duration) {
    if (fx.cancelled) return;
    const frame = eventScene.measure();
    const point = visibleLot(frame, tile);
    const slip = eventScene.receipt(fx, frame, cue, point, duration);
    try {
      await Promise.all([slip.motion, cue.type === 'rest' && point
        ? light(fx, cells[tile].flash, { kind: 'rest', color: INCOME, duration }) : undefined]);
    } finally {
      slip.remove();
    }
  }

  async function animateTransfer(fx, effect, tile, pace, delay = 0) {
    if (delay) await fx.wait(delay);
    if (fx.cancelled) return;
    const { type, seat } = effect;
    if (type !== 'start') ui.setStatus(`${seatName(seat)} · ${type === 'event' ? '抽取机缘' : '结算中'}`);
    const cue = settlementCue(effect, BOARD[tile], seatName);
    const actor = badges[seat];
    const lot = cells[tile];
    const { amount, income, delta } = cue;
    const creditor = cue.creditor === null ? null : badges[cue.creditor];
    const frame = eventScene.measure();
    const lotPoint = visibleLot(frame, tile);
    const purse = midpoint(actor.cash);
    const from = income ? lotPoint : purse;
    const to = income ? purse : creditor ? midpoint(creditor.cash) : lotPoint;
    const flies = amount > 0 && from && to && frame.visible(from) && frame.visible(to);
    // 任何一席放不下时，整笔金额交给回执。飞筹只标方向，不再复写金额。
    const inWallet = amount > 0 && eventScene.fitsWallet(frame, actor, delta)
      && (!creditor || eventScene.fitsWallet(frame, creditor, amount));
    const money = inWallet ? '' : cue.result;
    const reveal = type === 'event' ? 156 * pace : 0;
    const flight = (flies ? type === 'buy' ? 380 : 335 : amount ? 140 : 68) * pace;
    const tail = (type === 'buy' ? 390 : 340) * pace;
    const color = type === 'buy' || type === 'upgrade' ? SEAT_COLORS[seat] : cue.color;
    const slip = eventScene.receipt(fx, frame, { ...cue, title: cue.before ?? cue.title,
      mark: reveal ? '机' : type === 'buy' ? '◇' : cue.mark, color }, lotPoint, reveal + flight + tail, reveal ? '' : money);

    const account = (player, change, duration) => Promise.all([
      light(fx, player.flash, { kind: change > 0 ? 'credit' : 'debit', color: change > 0 ? INCOME : EXPENSE, duration }),
      inWallet ? eventScene.wallet(fx, player, change, duration) : undefined,
    ]);

    async function settle() {
      if (reveal) {
        await fx.wait(reveal);
        if (fx.cancelled) return;
        slip.write(cue.title, cue.mark, money);
      }
      const cues = [];
      if (amount && !income) cues.push(account(actor, delta, flight + tail * .61));
      if (flies) {
        const chip = document.createElement('span');
        chip.className = 'monopoly-motion-chip';
        chip.dataset.e2e = 'monopoly-chip';
        chip.dataset.effect = type;
        chip.dataset.amount = amount;
        chip.style.color = income ? INCOME : type === 'buy' || type === 'upgrade' ? GOLD : EXPENSE;
        chip.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.7"/><path d="M9 5.8 12.2 9 9 12.2 5.8 9Z"/></svg>';
        const lift = Math.max(0, Math.min(25, Math.min(from[1], to[1]) - frame.screen.top - 12));
        cues.push(fx.fly(chip, chipRect(from), chipRect(to), { duration: flight, lift, tilt: income ? 12 : -12, fromScale: .72 }));
      }

      const impact = async () => {
        // 入账事件先亮来源、后亮钱包；买地和税关等收到钱时才打印。
        if (!income) await fx.wait(flight);
        if (fx.cancelled) return;
        if (cue.before && !reveal) slip.write(cue.title, cue.mark, money);
        const pulses = [];
        if (lotPoint) {
          const mark = amount || income ? cue.mark : '欠';
          pulses.push(light(fx, lot.flash, { kind: type, color, duration: tail * .79 }));
          pulses.push(eventScene.seal(fx, frame, lotPoint, { mark, color, type }, tail * .87));
          if (amount) pulses.push(fx.burst(chipRect(lotPoint), { color, count: type === 'buy' ? 8 : 5,
            radius: type === 'buy' ? 24 : 17, duration: tail * .81 }));
        }
        const received = async () => {
          if (income) await fx.wait(flight);
          if (!fx.cancelled && amount && (income || creditor)) await account(income ? actor : creditor, amount, tail * .91);
        };
        await Promise.all([...pulses, received()]);
      };
      await Promise.all([...cues, impact()]);
    }
    try {
      await Promise.all([slip.motion, settle()]);
    } finally {
      slip.remove();
    }
  }

  async function hopBoard(fx, move, start, pace) {
    const pawn = pawns[move.seat];
    const pawnRect = pawn.getBoundingClientRect();
    const frame = camera.frame();
    const anchor = pawnPoint(move.from, move.seat, pawn.hasAttribute('data-alone'));
    // 棋子在镜头内运动，只用未缩放地图的位移；屏幕特效另行投影。
    const delta = point => localDelta(point, anchor, frame.side);
    const lift = Math.min(3, frame.side / 73);
    const stepTime = 102 * pace;
    const count = move.path.length;
    const keyframes = [{ offset: 0, transform: pawnPose(0, 0), easing: 'ease-out' }];
    const cues = [];
    let previous = move.from;
    for (const [step, index] of move.path.entries()) {
      const final = step + 1 === count;
      const road = roadSegment(terrain, previous, index);
      const enter = step === 0 ? .12 : 0, arrive = final ? .89 : 1;
      // 起终停车位各留一小段，街道中段直接采样与高亮相同的路心。
      for (let i = step === 0 ? 0 : 1; i < road.length; i += 1) {
        const t = i / (road.length - 1);
        const [dx, dy] = delta(road[i]);
        const crest = Math.sin(Math.PI * t);
        keyframes.push({
          offset: (step + enter + (arrive - enter) * t) / count,
          transform: pawnPose(dx, dy - lift * crest, 1 + .08 * crest, 1 + .11 * crest),
        });
      }
      const delay = (step + arrive) * stepTime;
      const cue = final ? (state.phase === 'route' ? 'junction' : 'land') : BOARD[index].kind === 'tax' ? 'pass-gate' : 'step';
      const cueColor = cue === 'junction' ? INCOME : final ? GOLD : SEAT_COLORS[move.seat];
      if (index === 0 && start) cues.push(animateTransfer(fx, start, index, pace, delay));
      else if (frame.visible(frame.screen(cells[index].site))) cues.push(light(fx, cells[index].flash, {
        kind: cue, color: cueColor, duration: (final ? 170 : 120) * pace, delay, mark: cue === 'pass-gate' ? '›' : '',
      }));
      if (final) {
        const destination = pawnPoint(index, move.seat, standsAlone(move.seat, index));
        const [dx, dy] = delta(destination);
        keyframes.push({ offset: 1, transform: pawnPose(dx, dy) });
        const landing = frame.screen(destination);
        if (frame.visible(landing)) cues.push(fx.burst(chipRect(landing), { color: cueColor, count: 5,
          radius: Math.max(11, Math.min(26, pawnRect.width * 1.35)), duration: 184 * pace, delay }));
      }
      previous = index;
    }
    // 尾迹复用同一组弧线关键帧，不在帧内重测布局，也不推迟到下一个回合。
    const echo = document.createElement('i');
    echo.className = 'monopoly-pawn-echo';
    Object.assign(echo.style, { left: pawn.style.left, top: pawn.style.top,
      inlineSize: `${pawn.offsetWidth * .75}px`, color: SEAT_COLORS[move.seat] });
    pieces.prepend(echo);
    cues.push(fx.animate(echo, keyframes.map(frame => ({ ...frame, opacity: .55 * Math.sin(Math.PI * frame.offset) ** .6 })),
      { duration: count * stepTime, delay: 46 * pace }).finally(() => echo.remove()));
    cues.push(fx.animate(pawn, keyframes, { duration: count * stepTime }).then(() => {
      if (!fx.cancelled) setPawn(move.seat, move.to);
    }));
    await Promise.all(cues);
  }

  function animateBankruptcy(fx, seat, tile, pace) {
    const pawn = pawns[seat], duration = 414 * pace;
    return Promise.all([
      animateNote(fx, { type: 'bankruptcy', mark: '退', color: EXPENSE, title: '破产', caption: seatName(seat) }, tile, duration),
      light(fx, badges[seat].flash, { kind: 'bankruptcy', color: EXPENSE, duration, mark: '×' }),
      fx.animate(pawn, [
        { transform: pawnPose(0, 0, 1, 1), opacity: 1 },
        { transform: pawnPose(0, -3, 1.36, 1.36, -23), opacity: 1, offset: .3 },
        { transform: pawnPose(0, 5, .22, .22, 35), opacity: 0 },
      ], { duration, easing: 'ease-in-out' }).then(() => { if (!fx.cancelled) pawn.hidden = true; }),
    ]);
  }

  function finishPresentation(effect, pace) {
    const lot = cells[effect.tile];
    if (!visibleLot(eventScene.measure(), effect.tile)) return;
    const bought = effect.type === 'buy';
    const node = bought ? lot.cell.querySelector('.monopoly-claim') : lot.model.firstElementChild;
    void ui.motion.run(fx => fx.animate(node, bought
      ? [{ opacity: .54 }, { opacity: 1, offset: .30 }, { opacity: .80, offset: .58 }, { opacity: 1 }]
      : [{ transform: 'translateY(4px) scale(.86)', opacity: .45 },
        { transform: 'translateY(-3px) scale(1.08)', opacity: 1, offset: .58 }, { transform: 'translateY(0) scale(1)', opacity: 1 }],
    { duration: 260 * pace, easing: 'ease-out' }));
  }

  function advance() {
    if (inactive()) return;
    if (state.result) {
      if (resultShown) return;
      resultShown = true;
      mapInfo.hide();
      const { winners, ranking, reason } = state.result;
      ui.setStatus(reason === 'survivor' ? `${seatName(winners[0])}独存` : `${MAX_ROUNDS} 轮结束`);
      ui.play('end');
      ui.result({
        title: winners.length === 1 ? `${seatName(winners[0])}获胜` : '平局',
        rows: ranking.map(({ seat, rank, assets, bankrupt }) => [`第 ${rank} · ${seatName(seat)}`, `${assets}${bankrupt ? ' · 破产' : ''}`]),
      });
    } else if (state.seat !== 0) {
      timer = setTimeout(() => {
        timer = undefined;
        if (!inactive()) void run(chooseAction(state, mode));
      }, state.phase === 'roll' ? 260 : 140);
    }
  }

  async function run(action) {
    if (moving || inactive()) return;
    const { seat } = state;
    const previousDice = state.dice;
    const pace = seat === 0 ? 1 : .78;
    const effects = applyAction(state, action);
    const move = effects.find(effect => effect.type === 'move');
    const note = (type, title, mark, tile, color = SEAT_COLORS[seat]) =>
      ({ type, title, mark, tile, caption: `${seatName(seat)} · ${BOARD[tile].name}`, color });
    const passTile = state.players[seat].position;
    const pass = action.type === 'pass' && note('pass', '略过购置', '过', passTile);
    // 起点奖励属于途中，不能替代落点的选路、可购或歇息提示。
    const arrivalNote = move && (
      state.phase === 'route' ? note('fork', '选择路线', '岔', move.to, INCOME)
        : BOARD[move.to].kind === 'rest' ? note('rest', '歇息', '息', move.to, INCOME)
        : state.phase === 'purchase' ? note('arrival', '可购地契', '地', move.to)
        : undefined);
    let presented = false;
    try {
      if (effects.length || pass) {
        moving = true;
        root.setAttribute('data-moving', '');
        if (action.type === 'route') root.dataset.travelLane = action.tile >= OUTER_SIZE ? 'inner' : 'outer';
        renderControls();
        if (move) {
          ui.play('move');
          ui.setStatus(`${seatName(move.seat)} · ${move.dice ? `掷出 ${move.dice.join(' + ')}` : '行走中'}`);
        } else ui.setStatus(`${seatName(seat)} · ${pass ? '略过购置' : '结算中'}`);
        presented = await ui.motion.run(async fx => {
          if (fx.cancelled || camera.gesturing) return false;
          const start = effects.find(effect => effect.type === 'start');
          if (move) {
            if (move.dice) await tumbleDice(fx, previousDice, move.dice, pace);
            if (!fx.cancelled && move.path.length) {
              const lane = action.type === 'route' && (action.tile >= OUTER_SIZE
                ? BRANCHES.find(branch => branch.entry === move.from).name : '外街');
              await Promise.all([hopBoard(fx, move, start, pace),
                lane ? animateNote(fx, note('route', lane, '行', move.from, INCOME), move.from, 317 * pace) : undefined]);
            }
          }
          for (const effect of effects) {
            if (fx.cancelled) break;
            if (effect === move || effect === start) continue;
            if (effect.type === 'bankruptcy') await animateBankruptcy(fx, effect.seat, move.to, pace);
            else await animateTransfer(fx, effect, effectTile(effect, move), pace);
          }
          if (pass) await animateNote(fx, pass, passTile, 290 * pace);
          if (arrivalNote) await animateNote(fx, arrivalNote, move.to, 290 * pace);
          return !fx.cancelled;
        });
      }
    } finally {
      // 播完与中断共用一次收尾；旧局不得回填状态、日志或预约下一席。
      if (!inactive()) {
        moving = false;
        root.removeAttribute('data-moving');
        delete root.dataset.travelLane;
        if (move) landed = move.to;
        showEffects(effects, move, pass, arrivalNote);
        render();
        const deed = presented && effects.find(effect => effect.type === 'buy' || effect.type === 'upgrade');
        if (deed) finishPresentation(deed, pace);
        if (!state.result && seat !== state.seat && !camera.gesturing) {
          void ui.motion.run(fx => fx.animate(badges[state.seat].badge.firstElementChild, [
            { transform: 'scale(.88)' }, { transform: 'scale(1.11)', offset: .44 }, { transform: 'scale(1)' },
          ], { duration: 164, easing: 'ease-out' }));
        }
        advance();
      }
    }
  }

  for (const button of actions) button.addEventListener('click', event => {
    if (inactive() || button.disabled || event.detail > 1) return;
    const { enabled } = turnControls(state, selectedTile(), moving);
    const action = button.dataset.lane
      ? enabled.find(candidate => candidate.type === 'route' && candidate.tile === Number(button.dataset.tile))
      : enabled.find(candidate => candidate.type === button.dataset.e2e);
    if (!action) return;
    // 用键盘操作后把焦点留在操作区，不自动把长按 Enter 送进下一阶段。
    if (event.detail === 0 && root.ownerDocument.activeElement === button) actionRow.focus({ preventScroll: true });
    void run(action);
  });
  render();
  return () => {
    closed = true;
    clearTimeout(timer);
    ui.motion.cancel();
    camera.dispose();
    mapInfo.dispose();
    eventScene.dispose();
    root.remove();
  };
}
