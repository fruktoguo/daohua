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
      <polyline class="ludo-aim-shadow"/><polyline class="ludo-aim-line"/><circle class="ludo-aim-target" r=".49"/>
    </g>
  </svg>`;
}

const PIP_PATTERN = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const PLANE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.7c1 0 1.6 1.2 1.6 2.5v4l6.8 4.4v2.2l-6.8-2.3v4.1l2.1 1.7v1.6L12 19.8l-3.7 1.1v-1.6l2.1-1.7v-4.1l-6.8 2.3v-2.2l6.8-4.4v-4c0-1.3.6-2.5 1.6-2.5Z"/></svg>';
const STACK_OFFSETS = [[0, 0], [-.23, -.21], [.23, -.21], [-.23, .22], [.23, .22]];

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
    <div class="ludo-controls" role="group" aria-label="回合操作">
      <div class="ludo-readout"><strong class="ludo-turn" data-e2e="ludo-turn"></strong><span class="ludo-note"></span></div>
      <div class="ludo-die" data-e2e="dice" role="img">${Array.from({ length: 9 }, () => '<span class="ludo-pip"></span>').join('')}</div>
      <button type="button" class="ludo-roll" data-e2e="roll">掷骰</button>
      <div class="ludo-choices" data-visible="false">${PIECES.map((piece) => (
        `<button type="button" class="ludo-choice ludo-color-0" data-e2e="pick-piece" data-piece="${piece}" aria-label="走 ${piece + 1} 号飞机">${piece + 1}</button>`
      )).join('')}</div>
      <div class="ludo-event" aria-live="polite"></div>
    </div>`;

  const board = root.querySelector('.ludo-board');
  const rollButton = root.querySelector('.ludo-roll');
  const die = root.querySelector('.ludo-die');
  const pips = Array.from(die.children);
  const turnName = root.querySelector('.ludo-turn');
  const note = root.querySelector('.ludo-note');
  const event = root.querySelector('.ludo-event');
  const candidateBar = root.querySelector('.ludo-choices');
  const candidates = Array.from(candidateBar.children);
  const aim = root.querySelector('.ludo-aim');
  const aimLines = aim.querySelectorAll('polyline');
  const aimTarget = aim.querySelector('circle');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const goals = SEATS.map((seat) => board.querySelectorAll(`[data-ludo-goal="${seat}"]`));
  let state = createState();
  let busy = null;
  let actor = state.turn;
  let bonus = false;
  let lastEvent = '';
  let disposed = false;
  let timer = null;
  let selectable = [];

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
    node.append(label, tally);
    board.append(node);
    return { node, tally };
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
  rollButton.addEventListener('click', () => { if (state.turn === 0) startRoll(); });

  function bindChoice(node, piece) {
    node.addEventListener('click', () => { if (state.turn === 0 && !node.disabled) startMove(piece); });
    node.addEventListener('pointerenter', () => showAim(piece));
    node.addEventListener('focus', () => showAim(piece));
    node.addEventListener('pointerleave', clearAim);
    node.addEventListener('blur', clearAim);
  }

  function clearAim() {
    aim.dataset.visible = 'false';
  }

  function showAim(piece) {
    const move = selectable.find((candidate) => candidate.piece === piece);
    if (!move) return;
    const points = [move.from, ...move.steps.map(({ position }) => position)]
      .map((position) => positionOnBoard(0, piece, position));
    for (const line of aimLines) line.setAttribute('points', pathThrough(points));
    const [x, y] = points.at(-1);
    aimTarget.setAttribute('cx', x);
    aimTarget.setAttribute('cy', y);
    aim.dataset.visible = 'true';
  }

  function renderPieces() {
    const stacks = new Map();
    const legalIds = new Set(selectable.map(({ piece }) => piece));
    state.pieces.forEach((fleet, seat) => {
      const finished = fleet.filter((position) => position === FINISH).length;
      seats[seat].tally.textContent = `${finished}/${PIECE_COUNT}`;
      seats[seat].tally.setAttribute('aria-label', `归巢 ${finished}/${PIECE_COUNT}`);
      seats[seat].node.dataset.finished = finished;
      goals[seat].forEach((mark, piece) => { mark.dataset.filled = String(piece < finished); });
      fleet.forEach((position, piece) => {
        const node = pieces[seat][piece];
        const enabled = seat === 0 && legalIds.has(piece);
        node.disabled = !enabled;
        node.dataset.legal = String(enabled);
        node.dataset.position = position;
        node.dataset.zone = zone(position);
        node.hidden = position === FINISH;
        if (node.hidden) return;
        const point = positionOnBoard(seat, piece, position);
        const key = point.join(',');
        if (!stacks.has(key)) stacks.set(key, []);
        stacks.get(key).push({ node, point });
      });
    });
    for (const stack of stacks.values()) {
      stack.forEach(({ node, point: [x, y] }, i) => {
        const stacked = stack.length > 1;
        const [dx, dy] = STACK_OFFSETS[stacked ? i + 1 : 0];
        node.dataset.stacked = String(stacked);
        setPosition(node, [x + dx, y + dy]);
      });
    }
    candidates.forEach((node, piece) => { node.disabled = !legalIds.has(piece); });
    candidateBar.dataset.visible = String(selectable.length > 0);
  }

  function paint() {
    const phase = busy ?? state.phase;
    const shownTurn = busy ? actor : state.turn;
    selectable = phase === 'move' && shownTurn === 0 ? legalMoves(state) : [];
    const label = phase === 'finished' ? '获胜'
      : phase === 'rolling' ? '掷骰中'
      : phase === 'passing' ? '无棋可走'
      : phase === 'moving' ? '行棋'
      : phase === 'move' ? '选棋'
      : bonus ? '加掷' : '待掷骰';
    root.dataset.phase = phase;
    root.dataset.turn = shownTurn;
    root.dataset.winner = state.winner ?? '';
    const name = ui.players[shownTurn].name;
    turnName.className = `ludo-turn ludo-color-${shownTurn}`;
    turnName.textContent = name;
    note.textContent = label;
    event.textContent = lastEvent;
    seats.forEach(({ node }, seat) => { node.dataset.active = String(seat === shownTurn); });
    rollButton.disabled = phase !== 'roll' || shownTurn !== 0;
    die.dataset.value = state.die ?? '';
    die.setAttribute('aria-label', state.die === null ? '尚未掷骰' : `骰子 ${state.die} 点`);
    pips.forEach((pip, index) => { pip.dataset.on = String(PIP_PATTERN[state.die ?? 0].includes(index)); });
    clearAim();
    renderPieces();
    ui.setStatus(`${name} · ${label}`);
  }

  // 任一时刻只保留下一拍；卸载既取消它，也阻止旧局按钮再触发回调。
  function later(fn, ms) {
    timer = window.setTimeout(() => {
      timer = null;
      if (!disposed) fn();
    }, ms);
  }

  function scheduleCpu() {
    if (state.turn === 0 || state.phase === 'finished') return;
    later(() => {
      if (state.phase === 'roll') startRoll();
      else startMove(chooseMove(state, mode));
    }, state.phase === 'roll' ? 290 : 190);
  }

  function startRoll() {
    if (disposed || busy || state.phase !== 'roll') return;
    actor = state.turn;
    state = rollDice(state);
    busy = 'rolling';
    bonus = false;
    lastEvent = '';
    ui.play('deal');
    paint();
    later(() => {
      if (state.phase === 'move') {
        busy = null;
        paint();
        scheduleCpu();
      } else {
        busy = 'passing';
        paint();
        later(() => {
          busy = null;
          paint();
          scheduleCpu();
        }, 190);
      }
    }, reduceMotion.matches ? 25 : 150);
  }

  function startMove(piece) {
    if (disposed || busy || state.phase !== 'move') return;
    actor = state.turn;
    const { state: next, move } = playMove(state, piece);
    const token = pieces[actor][piece];
    busy = 'moving';
    paint();
    ui.play('move');

    function finish() {
      delete token.dataset.motion;
      state = next;
      busy = null;
      bonus = state.turn === actor && state.phase !== 'finished';
      const kind = move.steps.at(-1).kind;
      lastEvent = move.captures.length ? `撞回 ×${move.captures.length}`
        : move.to === FINISH ? '归巢' : kind === 'step' ? '' : PHASE_LABEL[kind];
      paint();
      if (state.phase === 'finished') {
        ui.play('end');
        ui.result({
          title: state.winner === 0 ? '你赢了' : `${ui.players[state.winner].name}获胜`,
          rows: state.pieces.map((fleet, seat) => [ui.players[seat].name, `归巢 ${fleet.filter((pos) => pos === FINISH).length}/${PIECE_COUNT}`]),
        });
        return;
      }
      if (move.captures.length || move.to === FINISH) ui.play('score');
      scheduleCpu();
    }

    if (reduceMotion.matches) { finish(); return; }
    function step(index) {
      if (index === move.steps.length) { finish(); return; }
      const { position, kind } = move.steps[index];
      const duration = kind === 'step' ? 53 : kind === 'flight' ? 230 : 150;
      token.dataset.motion = kind;
      token.dataset.stacked = 'false';
      token.style.setProperty('--ludo-motion-ms', `${duration}ms`);
      setPosition(token, positionOnBoard(actor, piece, position));
      if (event.textContent !== PHASE_LABEL[kind]) event.textContent = PHASE_LABEL[kind];
      later(() => step(index + 1), duration);
    }
    step(0);
  }

  ui.field.append(root);
  paint();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    root.remove();
  };
}
