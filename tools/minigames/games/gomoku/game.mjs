import { BLACK, SIZE, WHITE, chooseMove, createGame, playMove } from './engine.mjs';

export const game = {
  title: '五子棋',
  modeLabel: '难度',
  options: [
    { value: 'easy', label: '简单' },
    { value: 'normal', label: '普通' },
    { value: 'hard', label: '困难' },
  ],
  defaultMode: 'normal',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const color = side => side === BLACK ? 'black' : 'white';
const boardXY = index => [index % SIZE, Math.floor(index / SIZE)];
const pointIndex = point => Number(point.dataset.index);
const refocusGrid = new WeakSet();

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function seat(player, side) {
  const node = element('div', 'gomoku-seat');
  node.dataset.e2e = `gomoku-seat-${color(side)}`;
  if (player.src) {
    const avatar = element('img', 'gomoku-avatar');
    avatar.src = player.src;
    avatar.alt = '';
    avatar.draggable = false;
    node.append(avatar);
  }
  const identity = element('div', 'gomoku-identity');
  identity.append(
    element('strong', 'gomoku-name', player.name),
    element('span', 'gomoku-role', side === BLACK ? '黑子' : '白子 · 电脑'),
  );
  const badge = element('span', 'gomoku-seat-stone');
  badge.dataset.stone = color(side);
  badge.setAttribute('aria-hidden', 'true');
  const light = element('span', 'gomoku-seat-light');
  light.setAttribute('aria-hidden', 'true');
  node.append(identity, badge, light);
  return { node, badge, light };
}

function passTurn(fx, seat) {
  return fx.animate(seat.light, [
    { transform: 'scale(.96,.84)', opacity: 0 },
    { transform: 'scale(1)', opacity: 1, offset: .32 },
    { transform: 'scale(1.03,1.12)', opacity: 0 },
  ], { duration: 210, easing: 'ease-out' });
}

function drawLines() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const far = SIZE * 2 - 1;
  svg.classList.add('gomoku-lines');
  svg.setAttribute('viewBox', `0 0 ${far + 1} ${far + 1}`);
  svg.setAttribute('aria-hidden', 'true');
  const border = document.createElementNS(SVG_NS, 'path');
  border.classList.add('gomoku-line-border');
  border.setAttribute('d', `M1 1H${far}V${far}H1Z`);
  const lines = document.createElementNS(SVG_NS, 'path');
  lines.classList.add('gomoku-line-inner');
  lines.setAttribute('d', Array.from({ length: SIZE - 2 }, (_, i) => {
    const pos = i * 2 + 3;
    return `M${pos} 1V${far}M1 ${pos}H${far}`;
  }).join(''));
  svg.append(lines, border);

  for (const [x, y] of [[7, 7], [23, 7], [15, 15], [7, 23], [23, 23]]) {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.classList.add('gomoku-star');
    dot.setAttribute('cx', String(x));
    dot.setAttribute('cy', String(y));
    dot.setAttribute('r', '.17');
    svg.append(dot);
  }
  return svg;
}

function labelPoint(point) {
  const { row, col, stone, last, win, preview } = point.dataset;
  const value = stone === 'empty' ? '空' : stone === 'black' ? '黑子' : '白子';
  point.setAttribute('aria-label', `第 ${Number(row) + 1} 行第 ${Number(col) + 1} 列，${value}${preview ? '，待落' : ''}${last ? '，最后一手' : ''}${win ? '，胜线' : ''}`);
}

function markWin(point) {
  if (point.dataset.win) return;
  point.dataset.win = 'true';
  labelPoint(point);
}

async function sweepWin(fx, board, cells, lastMove, winningLine) {
  const [originX, originY] = boardXY(lastMove);
  const tracks = new Map();
  // 胜线可能交叉。按经过最后一手的斜率分组，再沿每条线依次点亮。
  for (const index of winningLine) {
    if (index === lastMove) continue;
    const [x, y] = boardXY(index);
    const slope = x === originX ? Infinity : (y - originY) / (x - originX);
    if (!tracks.has(slope)) tracks.set(slope, [lastMove]);
    tracks.get(slope).push(index);
  }

  const sweep = 360;
  const duration = 480;
  const arrival = new Map();
  const layer = element('div', 'gomoku-win-trace');
  layer.setAttribute('aria-hidden', 'true');
  board.append(layer);
  const beams = [...tracks.values()].map(track => {
    track.sort((a, b) => a - b);
    const [startX, startY] = boardXY(track[0]);
    const [endX, endY] = boardXY(track.at(-1));
    const dx = endX - startX, dy = endY - startY;
    const line = element('span', 'gomoku-win-line');
    line.style.left = `${(startX + .5) * 100 / SIZE}%`;
    line.style.top = `${(startY + .5) * 100 / SIZE}%`;
    line.style.width = `${Math.hypot(dx, dy) * 100 / SIZE}%`;
    line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    const beam = element('span', 'gomoku-win-beam');
    line.append(beam);
    layer.append(line);
    track.forEach((index, step) => {
      const time = sweep * step / (track.length - 1);
      arrival.set(index, Math.min(time, arrival.get(index) ?? sweep));
    });
    return fx.animate(beam, [
      { transform: 'scaleX(0)', opacity: 1 },
      { transform: 'scaleX(1)', opacity: 1, offset: sweep / duration },
      { transform: 'scaleX(1)', opacity: 0 },
    ], { duration });
  });
  try {
    await Promise.all([...beams, ...[...arrival].map(async ([index, time]) => {
      if (time > 0) await fx.wait(time);
      if (!fx.cancelled) markWin(cells[index]);
    })]);
  } finally {
    layer.remove();
  }
}

export function mountGame(ui, mode) {
  const state = createGame();
  const layout = element('div', 'gomoku-layout');
  layout.dataset.e2e = 'gomoku';
  const seats = element('div', 'gomoku-seats');
  const human = seat(ui.players[0], BLACK), computer = seat(ui.players[1], WHITE);
  const seatOf = side => side === BLACK ? human : computer;
  seats.append(human.node, computer.node);

  const board = element('div', 'gomoku-board');
  board.dataset.e2e = 'gomoku-board';
  board.dataset.moves = '0';
  const grid = element('div', 'gomoku-grid');
  const doc = grid.ownerDocument;
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', '五子棋棋盘');
  const cells = [];
  for (let row = 0; row < SIZE; row++) {
    const line = element('div', 'gomoku-row');
    line.setAttribute('role', 'row');
    for (let col = 0; col < SIZE; col++) {
      const tile = element('div', 'gomoku-cell');
      tile.setAttribute('role', 'gridcell');
      const button = element('button', 'gomoku-point');
      button.type = 'button';
      button.tabIndex = -1;
      button.dataset.e2e = 'gomoku-point';
      button.dataset.row = String(row);
      button.dataset.col = String(col);
      button.dataset.index = String(cells.length);
      button.dataset.stone = 'empty';
      labelPoint(button);
      cells.push(button);
      tile.append(button);
      line.append(tile);
    }
    grid.append(line);
  }
  const lines = drawLines();
  const aim = document.createElementNS(SVG_NS, 'path');
  aim.classList.add('gomoku-aim');
  lines.append(aim);
  board.append(lines, grid);
  layout.append(seats, board);
  ui.field.append(layout);

  let cursor = (SIZE ** 2 - 1) / 2;
  let moving = false;
  let touchAim, pointerPress, spacePress;
  cells[cursor].tabIndex = 0;

  const pointOf = event => event.target.closest('.gomoku-point');
  const acceptsInput = () => !moving && !ui.motion.disposed && state.turn === BLACK && !state.winner && !state.draw;
  const canChoose = point => point && acceptsInput() && state.board[pointIndex(point)] === 0;

  function setTouchAim(point) {
    if (point === touchAim) return;
    if (touchAim) {
      delete touchAim.dataset.preview;
      labelPoint(touchAim);
    }
    touchAim = point;
    if (!point) {
      aim.removeAttribute('d');
      return;
    }
    point.dataset.preview = 'touch';
    labelPoint(point);
    const [col, row] = boardXY(pointIndex(point));
    const far = SIZE * 2 - 1;
    aim.setAttribute('d', `M${2 * col + 1} 1V${far}M1 ${2 * row + 1}H${far}`);
  }

  function clearActivation() {
    pointerPress = spacePress = undefined;
    setTouchAim();
  }

  function syncInput() {
    const playable = acceptsInput();
    if (!playable) clearActivation();
    grid.setAttribute('aria-disabled', String(!playable));
  }

  function select(index) {
    if (cursor === index) return;
    cells[cursor].tabIndex = -1;
    cursor = index;
    cells[cursor].tabIndex = 0;
  }

  const resultTitle = () => state.draw ? '和棋' : state.winner === BLACK ? '你胜' : '电脑胜';

  function syncTurn() {
    const finished = Boolean(state.winner || state.draw);
    board.dataset.turn = finished ? 'ended' : color(state.turn);
    syncInput();
    human.node.setAttribute('aria-current', String(!finished && state.turn === BLACK));
    computer.node.setAttribute('aria-current', String(!finished && state.turn === WHITE));
    ui.setStatus(finished ? resultTitle() : moving ? '落子中' : state.turn === BLACK ? '轮到你' : '电脑思考');
  }

  async function move(index) {
    if (moving || ui.motion.disposed) return;
    const previous = state.lastMove;
    const side = state.turn;
    if (!playMove(state, index)) return;

    // 先确认规则和锁住输入；取消演出不会撤回已经生效的落子。
    moving = true;
    syncInput();
    ui.setStatus('落子中');
    board.dataset.moves = String(state.moves);
    if (previous === -1) ui.motion.cancel();
    else {
      delete cells[previous].dataset.last;
      labelPoint(cells[previous]);
    }
    const point = cells[index];
    const stone = element('span', 'gomoku-stone');
    stone.setAttribute('aria-hidden', 'true');
    const shade = color(side);
    point.dataset.stone = shade;
    point.dataset.last = 'true';
    point.setAttribute('aria-disabled', 'true');
    labelPoint(point);
    point.append(stone);

    const finished = Boolean(state.winner || state.draw);
    await ui.motion.run(async fx => {
      let target;
      if (!fx.cancelled) {
        point.dataset.flying = '';
        target = stone.getBoundingClientRect();
        const flyer = element('span', 'gomoku-fly-stone');
        flyer.dataset.stone = shade;
        const source = seatOf(side).badge.getBoundingClientRect();
        await fx.fly(flyer, source, target, {
          duration: 285,
          lift: Math.min(40, 18 + target.width * .8),
          tilt: side === BLACK ? -12 : 12,
        });
        delete point.dataset.flying;
      }
      if (ui.motion.disposed) return;
      ui.play('move');
      if (!finished) syncTurn();
      if (fx.cancelled) return;

      await Promise.all([
        fx.animate(stone, [
          { transform: 'scale(1)' },
          { transform: 'scale(1.13,.80)', offset: .23 },
          { transform: 'scale(.98,1.04)', offset: .57 },
          { transform: 'scale(1)' },
        ], { duration: 155 }),
        fx.burst(target, { color: '#ffe1a1', count: 5, duration: 185 }),
        !finished && passTurn(fx, seatOf(state.turn)),
      ]);
      if (state.winner && !fx.cancelled) await sweepWin(fx, board, cells, index, state.winningLine);
    });
    if (ui.motion.disposed) return;
    moving = false;
    syncTurn();

    if (finished) {
      for (const placed of state.winningLine) markWin(cells[placed]);
      ui.play('end');
      ui.result({ title: resultTitle(), rows: [['落子', String(state.moves)]] });
    } else if (state.turn === WHITE) {
      void move(chooseMove(state, mode).index);
    }
  }

  grid.addEventListener('focusin', event => {
    const point = pointOf(event);
    if (!point) return;
    select(pointIndex(point));
    if (point.matches(':focus-visible')) grid.dataset.input = 'keyboard';
  });
  grid.addEventListener('focusout', () => {
    spacePress = undefined;
    setTouchAim();
  });
  grid.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || grid.dataset.input === 'pointer') return;
    grid.dataset.input = 'pointer';
    setTouchAim();
  });
  grid.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const point = pointOf(event);
    const { pointerType, pointerId } = event;
    grid.dataset.input = pointerType === 'touch' ? 'touch' : 'pointer';
    pointerPress = canChoose(point) ? { point, pointerType, pointerId } : undefined;
    if (!pointerPress || pointerType !== 'touch' || (touchAim && touchAim !== point)) setTouchAim();
  });
  grid.addEventListener('pointerup', event => {
    const press = pointerPress;
    if (press?.pointerType !== 'touch' || event.pointerId !== press.pointerId) return;
    // 触屏隐式捕获仍可能把移出格子的抬手派到原点；按实际抬手位置判断。
    if (doc.elementFromPoint(event.clientX, event.clientY)?.closest('.gomoku-point') !== press.point) clearActivation();
  });
  grid.addEventListener('pointercancel', event => {
    if (event.pointerId === pointerPress?.pointerId) clearActivation();
  });
  grid.addEventListener('click', event => {
    const point = pointOf(event);
    // 指针必须在本次可操作阶段按下同一点；原生键盘和辅助技术的 click 不需要指针手势。
    const fromPointer = event.detail > 0;
    const press = pointerPress;
    if (fromPointer) pointerPress = undefined;
    if (!canChoose(point) || (fromPointer && press?.point !== point)) return;
    if (fromPointer && event.pointerType && press.pointerId !== event.pointerId) return;
    const index = pointIndex(point);
    select(index);
    if (fromPointer && press.pointerType === 'touch' && touchAim !== point) {
      point.focus({ preventScroll: true });
      grid.dataset.input = 'touch';
      setTouchAim(point);
      return;
    }
    void move(index);
  });
  grid.addEventListener('keydown', event => {
    const activates = event.key === 'Enter' || event.key === ' ';
    if (!activates && (event.altKey || event.ctrlKey || event.metaKey)) return;
    grid.dataset.input = 'keyboard';
    if (event.key === 'Escape') {
      clearActivation();
      return;
    }
    if (activates) {
      const point = pointOf(event);
      if (event.repeat || !canChoose(point)) event.preventDefault();
      else if (event.key === ' ') spacePress = point;
      return;
    }
    const row = Math.floor(cursor / SIZE);
    const col = cursor % SIZE;
    let next = cursor;
    switch (event.key) {
      case 'ArrowLeft': if (col > 0) next--; break;
      case 'ArrowRight': if (col < SIZE - 1) next++; break;
      case 'ArrowUp': if (row > 0) next -= SIZE; break;
      case 'ArrowDown': if (row < SIZE - 1) next += SIZE; break;
      case 'Home': next = row * SIZE; break;
      case 'End': next = (row + 1) * SIZE - 1; break;
      default: return;
    }
    event.preventDefault();
    select(next);
    cells[next].focus({ preventScroll: true });
  });
  grid.addEventListener('keyup', event => {
    if (event.key !== ' ') return;
    const point = pointOf(event);
    if (spacePress !== point || !canChoose(point)) event.preventDefault();
    spacePress = undefined;
  });

  const listeners = new AbortController();
  const lifetime = { signal: listeners.signal };
  doc.addEventListener('click', event => {
    if (!grid.contains(event.target)) clearActivation();
  }, { ...lifetime, capture: true });
  doc.addEventListener('fullscreenchange', clearActivation, lifetime);
  doc.addEventListener('visibilitychange', clearActivation, lifetime);
  doc.defaultView.addEventListener('resize', clearActivation, lifetime);
  syncTurn();
  if (refocusGrid.delete(ui.field)) cells[cursor].focus({ preventScroll: true });

  void ui.motion.run(fx => {
    if (fx.cancelled) return;
    return Promise.all([
      fx.animate(lines, [{ opacity: .32 }, { opacity: 1 }], { duration: 270, easing: 'ease-out' }),
      fx.burst(cells[cursor].getBoundingClientRect(), { count: 0, radius: 24, duration: 300 }),
      passTurn(fx, human),
    ]);
  });

  return () => {
    if (grid.contains(doc.activeElement)) refocusGrid.add(ui.field);
    listeners.abort();
    layout.remove();
  };
}
