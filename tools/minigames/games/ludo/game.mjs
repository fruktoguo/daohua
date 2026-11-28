import {
  SEAT_COUNT, PIECE_COUNT, HANGAR, LAUNCH, RING_LENGTH, FINISH, FLIGHT_FROM, FLIGHT_TO,
  createState, rollDice, trackIndex, legalMoves, playMove, chooseMove,
} from './engine.mjs';

export const game = {
  title: '飞行棋',
  modeLabel: '难度',
  options: [{ value: 'easy', label: '简单' }, { value: 'normal', label: '普通' }, { value: 'hard', label: '困难' }],
  defaultMode: 'normal',
};

const BOARD_SIZE = 16;
const CENTER = BOARD_SIZE / 2;
const RING_QUARTER = [
  [7, 14.93], [5.85, 14.93], [4.70, 14.83], [4.66, 13.74], [4.65, 12.65],
  [5.71, 12.61], [5.57, 11.52], [4.48, 11.53], [3.36, 11.52], [2.24, 11.37],
  [1.10, 10.62], [1.07, 9.30], [1.07, 8],
];
const HOME_Y = [13.84, 12.81, 11.78, 10.75, 9.68, 8.72];
const PHASE_LABEL = { launch: '起飞', step: '行棋', hop: '跳格', flight: '飞行' };
const SEATS = Array.from({ length: SEAT_COUNT }, (_, seat) => seat);
const PIECES = Array.from({ length: PIECE_COUNT }, (_, piece) => piece);

/** 以同一份棋形旋转四区，环线索引与引擎共享；座位铭牌保持朝上。 */
function rotate(point, turns) {
  let [x, y] = point;
  for (let i = 0; i < turns; i++) [x, y] = [BOARD_SIZE - y, x];
  return [x, y];
}

const ring = SEATS.flatMap((seat) => RING_QUARTER.map((point) => rotate(point, seat)));
const runways = SEATS.map((seat) => HOME_Y.map((y) => rotate([CENTER, y], seat)));
const launches = SEATS.map((seat) => rotate([5.77, 13.68], seat));
const hangars = SEATS.map((seat) => rotate([2.35, 13.66], seat));

function positionOnBoard(seat, piece, position) {
  if (position === HANGAR) {
    const [x, y] = hangars[seat];
    return [x + (piece % 2 ? 0.72 : -0.72), y + (piece < 2 ? -0.41 : 0.84)];
  }
  if (position === LAUNCH) return launches[seat];
  return position < RING_LENGTH ? ring[trackIndex(seat, position)] : runways[seat][position - RING_LENGTH];
}

function pathThrough(points) {
  return points.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(' ');
}

function arrowHead([x, y], [toX, toY], size) {
  const dx = toX - x, dy = toY - y;
  const length = Math.hypot(dx, dy);
  const ux = dx / length, uy = dy / length;
  return pathThrough([
    [x - ux * size - uy * size * 0.6, y - uy * size + ux * size * 0.6],
    [x, y],
    [x - ux * size + uy * size * 0.6, y - uy * size - ux * size * 0.6],
  ]);
}

function boardArt() {
  const routes = SEATS.map((seat) => {
    const [from, to] = [ring[trackIndex(seat, FLIGHT_FROM)], ring[trackIndex(seat, FLIGHT_TO)]];
    const arrowTip = [from[0] * 0.22 + to[0] * 0.78, from[1] * 0.22 + to[1] * 0.78];
    return `<g class="ludo-color-${seat}">
      <polyline class="ludo-home-wire" points="${pathThrough([ring[trackIndex(seat, RING_LENGTH - 1)], ...runways[seat]])}"/>
      <polyline class="ludo-flight-wire" points="${pathThrough([from, to])}"/>
      <polyline class="ludo-flight-arrow" points="${arrowHead(arrowTip, to, 0.26)}"/>
      <polyline class="ludo-launch-wire" points="${pathThrough([launches[seat], rotate([7, 13.68], seat), ring[trackIndex(seat, 0)]])}"/>
    </g>`;
  }).join('');

  const garages = SEATS.map((seat) => {
    const [x, y] = hangars[seat];
    return `<g class="ludo-color-${seat}">
      <rect class="ludo-hangar" x="${x - 1.79}" y="${y - 1.79}" width="3.58" height="3.58" rx=".38"/>
      <rect class="ludo-hangar-line" x="${x - 1.65}" y="${y - 1.65}" width="3.3" height="3.3" rx=".28"/>
      <path class="ludo-hangar-line" d="M${x - 1.52},${y - .91}h3.04"/>
      ${PIECES.map((piece) => {
        const [px, py] = positionOnBoard(seat, piece, HANGAR);
        return `<circle class="ludo-dock" cx="${px}" cy="${py}" r=".48"/><circle class="ludo-dock-mark" cx="${px}" cy="${py}" r=".16"/>`;
      }).join('')}
    </g>`;
  }).join('');

  const cells = ring.map(([x, y], index) => {
    const seat = index % SEAT_COUNT;
    const laneStart = index === trackIndex(seat, 0);
    const gate = index === trackIndex(seat, FLIGHT_FROM);
    const arrival = index === trackIndex(seat, FLIGHT_TO);
    const direction = ring[(index + 1) % RING_LENGTH];
    const gateDirection = ring[trackIndex(seat, FLIGHT_TO)];
    return `<g class="ludo-color-${seat}">
      <rect class="ludo-cell${laneStart || gate || arrival ? ' ludo-cell--marked' : ''}" x="${x - .46}" y="${y - .46}" width=".92" height=".92" rx=".22"/>
      ${laneStart || gate ? `<polyline class="ludo-cell-chevron" points="${arrowHead([x, y], gate ? gateDirection : direction, .24)}"/>` : ''}
      ${arrival ? `<circle class="ludo-arrival-mark" cx="${x}" cy="${y}" r=".15"/>` : ''}
    </g>`;
  }).join('');

  const lanes = SEATS.map((seat) => {
    const [x, y] = launches[seat];
    return `<g class="ludo-color-${seat}">
      ${runways[seat].slice(0, -1).map(([cx, cy]) => (
        `<rect class="ludo-lane-cell" x="${cx - .43}" y="${cy - .43}" width=".86" height=".86" rx=".20"/>`
      )).join('')}
      <polyline class="ludo-cell-chevron" points="${arrowHead(runways[seat].at(-2), runways[seat].at(-1), .26)}"/>
      <circle class="ludo-launch" cx="${x}" cy="${y}" r=".43"/>
      <text class="ludo-launch-mark" x="${x}" y="${y + .12}">起</text>
    </g>`;
  }).join('');

  const goals = SEATS.map((seat) => (
    `<g class="ludo-color-${seat}" transform="rotate(${seat * 90} 8 8)">
      <path class="ludo-goal" d="M8 8 L8.91 8.91 A1.287 1.287 0 0 1 7.09 8.91 Z"/>
      ${PIECES.map((piece) => `<circle class="ludo-goal-mark" data-ludo-goal="${seat}" cx="${7.70 + 0.20 * piece}" cy="8.90" r=".067"/>`).join('')}
    </g>`
  )).join('');

  return `<svg class="ludo-art" viewBox="0 0 16 16" aria-hidden="true">
    <rect class="ludo-inlay" x=".25" y=".25" width="15.5" height="15.5" rx=".68"/>
    <circle class="ludo-compass" cx="8" cy="8" r="3.30"/>
    <circle class="ludo-compass ludo-compass--inner" cx="8" cy="8" r="2.75"/>
    <path class="ludo-compass ludo-compass--ticks" d="M6 6 L10 10 M10 6 L6 10 M8 4.96 V11.04 M4.96 8 H11.04"/>
    <polygon class="ludo-ring-wire" points="${pathThrough(ring)}"/>
    ${routes}${garages}${cells}${lanes}${goals}
    <circle class="ludo-goal-bezel" cx="8" cy="8" r="1.31"/>
    <circle class="ludo-goal-hub" cx="8" cy="8" r=".16"/>
    <g class="ludo-aim" data-visible="false">
      <polyline class="ludo-aim-shadow"/><polyline class="ludo-aim-line"/><circle class="ludo-aim-target" r=".56"/>
    </g>
  </svg>`;
}

const PIP_PATTERN = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const DIE_REST = [[0, 0], [0, 0], [0, -90], [-90, 0], [90, 0], [0, 90], [0, 180]];
const PLANE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.7c1 0 1.6 1.2 1.6 2.5v4l6.8 4.4v2.2l-6.8-2.3v4.1l2.1 1.7v1.6L12 19.8l-3.7 1.1v-1.6l2.1-1.7v-4.1l-6.8 2.3v-2.2l6.8-4.4v-4c0-1.3.6-2.5 1.6-2.5Z"/></svg>';
const STACK_OFFSETS = [[0, 0], [-.23, -.21], [.23, -.21], [-.23, .22], [.23, .22]];
// 普通格短弹，起飞、跳格和特殊航线分别拉开滞空时间与高度（棋格单位）。
const ARCS = {
  step: [100, .26, 7],
  launch: [265, 1.05, 13],
  hop: [290, 1.35, 17],
  flight: [445, 2.1, 23],
  capture: [360, 1.48, 27],
  home: [205, .38, 9],
};
const GOLD = '#a36128';

function dieArt() {
  return `<span class="ludo-die-shadow" aria-hidden="true"></span><span class="ludo-die-air" aria-hidden="true">
    <span class="ludo-die-cube">${PIP_PATTERN.slice(1).map((pips, face) => `
      <span class="ludo-die-face" data-face="${face + 1}">
        ${Array.from({ length: 9 }, (_, index) => `<i class="ludo-pip${pips.includes(index) ? ' ludo-pip--on' : ''}"></i>`).join('')}
      </span>`).join('')}</span></span>`;
}

function dieAngle(x, y) {
  return `translateZ(calc(-1 * var(--ludo-die-depth))) rotateX(${x}deg) rotateY(${y}deg)`;
}

function centeredRect(x, y, size) {
  return { left: x - size / 2, top: y - size / 2, width: size, height: size };
}

/** 落到友机堆时，动画与静态棋子共用格内偏移。 */
function arrangePieces(fleets) {
  const stacks = new Map();
  const layout = fleets.map((fleet, seat) => fleet.map((position, piece) => {
    if (position === FINISH) return null;
    const point = positionOnBoard(seat, piece, position);
    const location = { point, stacked: false };
    const key = point.join(',');
    if (!stacks.has(key)) stacks.set(key, []);
    stacks.get(key).push(location);
    return location;
  }));
  for (const stack of stacks.values()) {
    if (stack.length === 1) continue;
    stack.forEach((location, index) => {
      const [x, y] = location.point;
      const [dx, dy] = STACK_OFFSETS[index + 1];
      location.point = [x + dx, y + dy];
      location.stacked = true;
    });
  }
  return layout;
}

function flyPlane(fx, piece, kind, from, to, unit, toScale = 1) {
  const [duration, lift, tilt] = ARCS[kind];
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const options = { duration, lift: lift * unit, tilt: dx < 0 ? -tilt : tilt, toScale };
  const trails = kind === 'hop' || kind === 'flight' ? [34, 69].map((delay, index) => {
    const trail = document.createElement('span');
    trail.className = `ludo-fx-trail ludo-color-${piece.dataset.seat}`;
    trail.style.setProperty('--ludo-trail-heading', `${Math.atan2(dy, dx)}rad`);
    return fx.fly(trail, from, to, {
      ...options, duration: duration - delay, delay, fromScale: .84 - index * .19, toScale: .27,
    });
  }) : [];
  const airplane = piece.firstElementChild.cloneNode(true);
  airplane.classList.add('ludo-fx-plane', `ludo-color-${piece.dataset.seat}`);
  airplane.dataset.ludoFlight = kind;
  airplane.style.setProperty('--ludo-fx-badge', `${Math.max(6, Math.min(11, unit * .304))}px`);
  return Promise.all([...trails, fx.fly(airplane, from, to, options)]);
}

function setPosition(node, [x, y]) {
  node.style.setProperty('--ludo-x', `${(x / BOARD_SIZE) * 100}%`);
  node.style.setProperty('--ludo-y', `${(y / BOARD_SIZE) * 100}%`);
}

function zone(position) {
  if (position === HANGAR) return 'hangar';
  if (position === LAUNCH) return 'launch';
  if (position === FINISH) return 'finished';
  return position < RING_LENGTH ? 'track' : 'home';
}

export function mountGame(ui, mode) {
  const root = document.createElement('div');
  root.className = 'ludo-root';
  root.dataset.e2e = 'ludo';
  root.innerHTML = `<div class="ludo-board" data-e2e="ludo-board" role="group" aria-label="飞行棋棋盘">${boardArt()}</div>
    <div class="ludo-controls" role="group" aria-label="回合操作" tabindex="-1">
      <div class="ludo-readout"><strong class="ludo-turn" data-e2e="ludo-turn"></strong><span class="ludo-note"></span></div>
      <div class="ludo-die" data-e2e="dice" role="img">${dieArt()}</div>
      <button type="button" class="ludo-roll" data-e2e="roll">掷骰</button>
      <div class="ludo-choices" data-visible="false" role="group" aria-label="飞机编号">${PIECES.map((piece) => (
        `<button type="button" class="ludo-choice ludo-color-0" data-e2e="pick-piece" data-piece="${piece}">${piece + 1}</button>`
      )).join('')}</div>
      <div class="ludo-event" aria-live="polite"></div>
    </div>`;

  const board = root.querySelector('.ludo-board');
  const controls = root.querySelector('.ludo-controls');
  const rollButton = root.querySelector('.ludo-roll');
  const die = root.querySelector('.ludo-die');
  const dieAir = die.querySelector('.ludo-die-air');
  const dieCube = die.querySelector('.ludo-die-cube');
  const dieShadow = die.querySelector('.ludo-die-shadow');
  const turnName = root.querySelector('.ludo-turn');
  const note = root.querySelector('.ludo-note');
  const event = root.querySelector('.ludo-event');
  const candidateBar = root.querySelector('.ludo-choices');
  const candidates = Array.from(candidateBar.children);
  const aim = root.querySelector('.ludo-aim');
  const aimLines = aim.querySelectorAll('polyline');
  const aimTarget = aim.querySelector('circle');
  const { motion } = ui;
  const goals = SEATS.map((seat) => board.querySelectorAll(`[data-ludo-goal="${seat}"]`));
  const noHover = window.matchMedia('(hover: none)');
  const selectable = new Map();
  const preview = { pointer: null, keyboard: null };
  let latestPreview = 'pointer';
  let selected = null;
  let state = createState();
  let busy = false;
  let bonus = false;
  let lastEvent = '';
  let disposed = false;
  let timer = null;

  const seats = ui.players.map(({ name, src }, seat) => {
    const node = document.createElement('div');
    node.className = `ludo-seat ludo-color-${seat}`;
    node.dataset.e2e = 'ludo-seat';
    node.dataset.seat = seat;
    setPosition(node, [hangars[seat][0], hangars[seat][1] - 1.27]);
    if (src) {
      const avatar = document.createElement('img');
      avatar.className = 'ludo-avatar';
      avatar.alt = '';
      avatar.draggable = false;
      avatar.src = src;
      node.append(avatar);
    }
    const label = document.createElement('span');
    label.className = 'ludo-seat-name';
    label.textContent = name;
    const tally = document.createElement('span');
    tally.className = 'ludo-tally';
    const halo = document.createElement('span');
    halo.className = 'ludo-seat-halo';
    halo.setAttribute('aria-hidden', 'true');
    node.append(label, tally, halo);
    board.append(node);
    return { node, tally, halo };
  });

  const pieces = SEATS.map((seat) => PIECES.map((piece) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `ludo-piece ludo-color-${seat}`;
    node.dataset.e2e = 'piece';
    node.dataset.seat = seat;
    node.dataset.piece = piece;
    node.setAttribute('aria-label', `${ui.players[seat].name}的 ${piece + 1} 号飞机`);
    node.innerHTML = `<span class="ludo-token">${PLANE}<span class="ludo-piece-number" aria-hidden="true">${piece + 1}</span></span>`;
    if (seat === 0) bindChoice(node, piece);
    board.append(node);
    return node;
  }));
  candidates.forEach(bindChoice);
  rollButton.addEventListener('click', (event) => {
    if (rollButton.disabled) return;
    keepKeyboardFocus(event);
    if (selected === null) void startRoll();
    else void startMove(selected);
  });
  root.addEventListener('keydown', (event) => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    if (event.key === 'Escape' && selected !== null) {
      if (document.activeElement === rollButton) controls.focus({ preventScroll: true });
      selected = null;
      clearPreview();
      showTurn(state.phase, state.turn);
    }
  });
  window.addEventListener('blur', clearPreview);
  document.addEventListener('visibilitychange', clearPreview);

  function bindChoice(node, piece) {
    node.addEventListener('click', (event) => {
      if (node.disabled || !selectable.has(piece)) return;
      // 无悬停时先展示路线；两个入口都确认同一架飞机，不各自保留选择。
      const needsPreview = event.pointerType === 'touch' || event.pointerType === 'pen' || (event.detail > 0 && noHover.matches);
      if (selected !== piece && (selected !== null || needsPreview)) {
        selected = piece;
        updateAim();
        showTurn(state.phase, state.turn);
        return;
      }
      keepKeyboardFocus(event);
      void startMove(piece);
    });
    node.addEventListener('pointerenter', (event) => {
      if (event.pointerType !== 'touch') setPreview('pointer', node, piece);
    });
    node.addEventListener('focus', () => {
      if (node.matches(':focus-visible')) setPreview('keyboard', node, piece);
    });
    const leavePointer = (event) => {
      if (event.pointerType !== 'touch') leavePreview('pointer', node);
    };
    node.addEventListener('pointerleave', leavePointer);
    node.addEventListener('pointercancel', leavePointer);
    node.addEventListener('blur', () => leavePreview('keyboard', node));
  }

  function keepKeyboardFocus(event) {
    // 原生按钮禁用会丢失焦点；焦点暂留在操作区，玩家移走后不抢回来。
    if (event.detail === 0 && document.activeElement === event.currentTarget) {
      controls.focus({ preventScroll: true });
    }
  }

  function setPreview(source, node, piece) {
    if (!selectable.has(piece)) return;
    preview[source] = { node, piece };
    latestPreview = source;
    updateAim();
  }

  function leavePreview(source, node) {
    if (preview[source]?.node !== node) return;
    preview[source] = null;
    updateAim();
  }

  function clearPreview() {
    preview.pointer = preview.keyboard = null;
    updateAim();
  }

  function updateAim() {
    const fallback = latestPreview === 'pointer' ? preview.keyboard : preview.pointer;
    const piece = selected ?? (preview[latestPreview] ?? fallback)?.piece;
    const move = selectable.get(piece);
    for (const id of PIECES) {
      const active = String(move?.piece === id);
      const picked = selected === id;
      for (const node of [pieces[0][id], candidates[id]]) {
        node.dataset.active = active;
        node.dataset.selected = String(picked);
        if (picked) node.setAttribute('aria-current', 'true');
        else node.removeAttribute('aria-current');
      }
    }
    aim.dataset.visible = String(Boolean(move));
    aim.dataset.selected = String(selected !== null);
    if (!move) {
      for (const line of aimLines) line.removeAttribute('points');
      aimTarget.removeAttribute('cx');
      aimTarget.removeAttribute('cy');
      return;
    }
    const from = arrangePieces(state.pieces)[0][piece].point;
    const points = [from, ...move.steps.map(({ position }) => positionOnBoard(0, piece, position))];
    for (const line of aimLines) line.setAttribute('points', pathThrough(points));
    const [x, y] = points.at(-1);
    aimTarget.setAttribute('cx', x);
    aimTarget.setAttribute('cy', y);
  }

  function renderPieces(fleets, layout = arrangePieces(fleets)) {
    fleets.forEach((fleet, seat) => {
      const finished = fleet.filter((position) => position === FINISH).length;
      seats[seat].tally.textContent = `${finished}/${PIECE_COUNT}`;
      seats[seat].tally.setAttribute('aria-label', `归巢 ${finished}/${PIECE_COUNT}`);
      seats[seat].node.dataset.finished = finished;
      goals[seat].forEach((mark, piece) => { mark.dataset.filled = String(piece < finished); });
      fleet.forEach((position, piece) => {
        const node = pieces[seat][piece];
        const enabled = seat === 0 && selectable.has(piece);
        node.disabled = !enabled;
        node.dataset.legal = String(enabled);
        node.dataset.position = position;
        node.dataset.zone = zone(position);
        node.hidden = position === FINISH;
        if (seat === 0) {
          const choice = candidates[piece];
          choice.disabled = !enabled;
          choice.dataset.legal = node.dataset.legal;
          choice.dataset.zone = node.dataset.zone;
          const availability = node.hidden ? '，已归巢' : enabled ? '，可走' : '，不可走';
          choice.setAttribute('aria-label', `${piece + 1} 号飞机${availability}`);
        }
        if (node.hidden) return;
        const { point, stacked } = layout[seat][piece];
        node.dataset.stacked = String(stacked);
        setPosition(node, point);
      });
    });
    candidateBar.dataset.visible = String(selectable.size > 0);
  }

  function highlightSeat(turn) {
    seats.forEach(({ node }, seat) => { node.dataset.active = String(seat === turn); });
  }

  function showDie(value) {
    die.dataset.value = value ?? '';
    die.setAttribute('aria-label', value === null ? '尚未掷骰' : `骰子 ${value} 点`);
    dieCube.style.transform = dieAngle(...DIE_REST[value ?? 0]);
  }

  function showTurn(phase, turn) {
    const human = turn === 0;
    const label = phase === 'finished' ? '获胜'
      : phase === 'rolling' ? '掷骰中'
      : phase === 'passing' ? '无棋可走'
      : phase === 'handoff' ? '交接中'
      : phase === 'moving' ? '行棋中'
      : !human ? (bonus ? '待加掷' : '思考中')
      : phase === 'move' ? (selected === null ? '选飞机' : `${selected + 1}号已选`)
      : bonus ? '加掷' : '待掷骰';
    root.dataset.phase = phase;
    root.dataset.turn = turn;
    const name = ui.players[turn].name;
    turnName.className = `ludo-turn ludo-color-${turn}`;
    turnName.textContent = name;
    note.textContent = label;
    highlightSeat(turn);
    const action = busy || !human ? '' : phase === 'roll' ? 'roll' : phase === 'move' && selected !== null ? 'move' : '';
    rollButton.dataset.action = action;
    rollButton.disabled = action === '';
    rollButton.textContent = action === 'move' ? '行棋' : action === 'roll' && bonus ? '再掷' : '掷骰';
    ui.setStatus(`${name} · ${label}`);
  }

  function showEvent(text) {
    if (event.textContent !== text) event.textContent = text;
  }

  function paint(shown = state, phase = shown.phase, shownTurn = shown.turn) {
    selectable.clear();
    if (!busy && phase === 'move' && shownTurn === 0) {
      for (const move of legalMoves(state)) selectable.set(move.piece, move);
    }
    selected = null;
    clearPreview();
    showTurn(phase, shownTurn);
    root.dataset.winner = shown.winner ?? '';
    showEvent(phase === 'passing' ? '' : lastEvent);
    showDie(shown.die);
    renderPieces(shown.pieces);
  }

  function currentRound() {
    return !disposed && !motion.disposed;
  }

  // 一次确认只交棒一次；视觉取消不另开计时器，重开直接丢弃旧局的计时器。
  function scheduleCpu() {
    if (state.turn === 0 || state.phase === 'finished') return;
    timer = window.setTimeout(() => {
      timer = null;
      if (!currentRound()) return;
      if (state.phase === 'roll') void startRoll();
      else void startMove(chooseMove(state, mode));
    }, state.phase === 'roll' ? 290 : 190);
  }

  function settleAction(score = false) {
    busy = false;
    paint();
    if (state.phase === 'finished') {
      ui.play('end');
      ui.result({
        title: state.winner === 0 ? '你赢了' : `${ui.players[state.winner].name}获胜`,
        rows: state.pieces.map((fleet, seat) => [ui.players[seat].name, `归巢 ${fleet.filter((pos) => pos === FINISH).length}/${PIECE_COUNT}`]),
      });
      return;
    }
    if (state.turn === 0 && document.activeElement === controls) {
      const next = state.phase === 'move' ? candidates.find((node) => !node.disabled) : rollButton;
      next.focus({ preventScroll: true });
    }
    if (score) ui.play('score');
    scheduleCpu();
  }

  function seatPulse(fx, turn, victory = false) {
    return fx.animate(seats[turn].halo, [
      { transform: 'scale(.88)', opacity: 0 },
      { transform: 'scale(1.03)', opacity: 1, offset: .27 },
      { transform: `scale(${victory ? 1.38 : 1.21})`, opacity: 0 },
    ], { duration: victory ? 410 : 210, easing: 'ease-out' });
  }

  async function tumbleDie(fx, previous, confirmed, duration) {
    const [x, y] = DIE_REST[previous ?? 0];
    const [restX, restY] = DIE_REST[confirmed];
    const endX = 360 + restX, endY = 360 + restY;
    // 六面都是固定点阵，转一周后再回弹到规则已确认的朝向，不抽取展示骰点。
    const spins = [
      [0, x, y],
      [.22, x + (endX - x) * .23, y + (endY - y) * .14],
      [.49, x + (endX - x) * .60, y + (endY - y) * .55],
      [.73, endX - 18, endY - 13],
      [.86, endX + 7, endY + 5],
      [1, endX, endY],
    ];
    die.dataset.tumbling = 'true';
    try {
      await Promise.all([
        fx.animate(dieCube, spins.map(([offset, rx, ry]) => ({ offset, transform: dieAngle(rx, ry) })), { duration }),
        fx.animate(dieAir, [
          { transform: 'translate(0, 0) rotate(0deg)' },
          { transform: 'translate(-5px, -13px) rotate(-11deg)', offset: .26 },
          { transform: 'translate(3px, -7px) rotate(8deg)', offset: .55 },
          { transform: 'translate(1px, 2px) rotate(-4deg) scaleY(.94)', offset: .73 },
          { transform: 'translateY(-4px) rotate(2deg)', offset: .86 },
          { transform: 'translate(0, 0) rotate(0deg)' },
        ], { duration, easing: 'ease-in-out' }),
        fx.animate(dieShadow, [
          { transform: 'scale(1)', opacity: .76 },
          { transform: 'scale(.74)', opacity: .38, offset: .26 },
          { transform: 'scale(1.1)', opacity: .9, offset: .73 },
          { transform: 'scale(1)', opacity: .76 },
        ], { duration, easing: 'ease-out' }),
      ]);
    } finally {
      delete die.dataset.tumbling;
    }
  }

  async function startRoll() {
    if (!currentRound() || busy || state.phase !== 'roll') return;
    const before = state;
    state = rollDice(before);
    busy = true;
    bonus = false;
    lastEvent = '';
    ui.play('deal');
    paint(before, 'rolling');
    if (state.phase !== 'move') lastEvent = `${ui.players[before.turn].name}无棋可走`;
    try {
      await motion.run(async (fx) => {
        if (fx.cancelled) return;
        await tumbleDie(fx, before.die, state.die, before.turn === 0 ? 520 : 440);
        if (fx.cancelled || state.phase === 'move') return;
        paint(state, 'passing', before.turn);
        await fx.wait(120);
        if (!fx.cancelled) {
          showTurn('handoff', state.turn);
          showEvent(lastEvent);
          await seatPulse(fx, state.turn);
        }
      });
    } finally {
      if (currentRound()) settleAction();
    }
  }

  async function presentMove(fx, before, move, piece, victims) {
    if (fx.cancelled) return;
    const actor = before.turn;
    const bounds = board.getBoundingClientRect();
    const unit = bounds.width / BOARD_SIZE;
    const sizes = getComputedStyle(board);
    const pieceRatio = Number(sizes.getPropertyValue('--ludo-piece-ratio'));
    const size = bounds.width * pieceRatio * Number(sizes.getPropertyValue('--ludo-token-ratio'));
    const stackScale = Number(sizes.getPropertyValue('--ludo-stack-ratio')) / pieceRatio;
    const rectAt = ([x, y]) => centeredRect(bounds.left + x * unit, bounds.top + y * unit, size);
    const targetLayout = arrangePieces(state.pieces);
    const finalLocation = targetLayout[actor][move.piece];
    const victimStarts = victims.map((node) => node.firstElementChild.getBoundingClientRect());
    let from = piece.firstElementChild.getBoundingClientRect();
    piece.dataset.airborne = 'true';

    for (const [index, { position, kind }] of move.steps.entries()) {
      const slot = index === move.steps.length - 1 ? finalLocation : null;
      const to = rectAt(slot?.point ?? positionOnBoard(actor, move.piece, position));
      showEvent(PHASE_LABEL[kind]);
      await flyPlane(fx, piece, kind, from, to, unit, slot?.stacked ? stackScale : 1);
      if (fx.cancelled) return;
      from = to;
    }

    let mark;
    if (move.to === FINISH) {
      const filled = before.pieces[actor].filter((position) => position === FINISH).length;
      mark = goals[actor][filled].getBoundingClientRect();
      const target = centeredRect(mark.left + mark.width / 2, mark.top + mark.height / 2, size);
      await flyPlane(fx, piece, 'home', from, target, unit, .19);
      if (fx.cancelled) return;
    }

    // 只在确认的最终格发生撞击；落点和返航所用机位都来自同一份终态。
    for (const victim of victims) victim.dataset.airborne = 'true';
    renderPieces(state.pieces, targetLayout);
    delete piece.dataset.airborne;
    showEvent(lastEvent);
    if (victims.length) {
      await Promise.all([
        fx.burst(from, { color: '#9f3b29', count: 6, radius: unit * .9, duration: 280 }),
        ...victims.map(async (victim, index) => {
          const { seat, piece: id } = move.captures[index];
          await flyPlane(fx, victim, 'capture', victimStarts[index], rectAt(targetLayout[seat][id].point), unit);
          if (!fx.cancelled) delete victim.dataset.airborne;
        }),
      ]);
    }
    if (fx.cancelled) return;
    const victory = state.phase === 'finished';
    if (state.turn !== actor) showTurn('handoff', state.turn);
    await Promise.all([
      ...(mark ? [fx.burst(mark, {
        color: GOLD, count: victory ? 8 : 4, radius: unit * (victory ? 1.58 : .72), duration: victory ? 410 : 235,
      })] : []),
      ...(victory || state.turn !== actor || bonus ? [seatPulse(fx, state.turn, victory)] : []),
    ]);
  }

  async function startMove(id) {
    if (!currentRound() || busy || state.phase !== 'move') return;
    const before = state;
    const { state: next, move } = playMove(before, id);
    const piece = pieces[before.turn][id];
    const victims = move.captures.map(({ seat, piece }) => pieces[seat][piece]);
    // 规则在第一帧前一次性生效；播放期间只暂留旧盘面，取消后必重绘终态。
    state = next;
    busy = true;
    bonus = state.turn === before.turn && state.phase !== 'finished';
    lastEvent = '';
    paint(before, 'moving');
    const kind = move.steps.at(-1).kind;
    const name = ui.players[before.turn].name;
    const stack = state.pieces[before.turn].filter((position) => position === move.to).length;
    lastEvent = victims.length ? `${name}撞回 ×${victims.length}`
      : move.to === FINISH ? `${name}${id + 1}号归巢`
      : stack > 1 ? `${name}叠子 ×${stack}` : kind === 'step' ? '' : `${name}${PHASE_LABEL[kind]}`;
    ui.play('move');
    try {
      await motion.run((fx) => presentMove(fx, before, move, piece, victims));
    } finally {
      if (currentRound()) {
        delete piece.dataset.airborne;
        for (const victim of victims) delete victim.dataset.airborne;
        settleAction(victims.length > 0 || move.to === FINISH);
      }
    }
  }

  ui.field.append(root);
  paint();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    window.removeEventListener('blur', clearPreview);
    document.removeEventListener('visibilitychange', clearPreview);
    root.remove();
  };
}
