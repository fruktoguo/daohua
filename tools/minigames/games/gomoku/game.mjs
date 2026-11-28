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
const stoneName = side => side === BLACK ? '黑子' : '白子';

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
  node.append(identity, badge);
  return node;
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

function pointLabel(row, col, value) {
  return `第 ${row + 1} 行第 ${col + 1} 列，${value}`;
}

export function mountGame(ui, mode) {
  const state = createGame();
  const layout = element('div', 'gomoku-layout');
  layout.dataset.e2e = 'gomoku';
  const seats = element('div', 'gomoku-seats');
  const human = seat(ui.players[0], BLACK), computer = seat(ui.players[1], WHITE);
  seats.append(human, computer);

  const board = element('div', 'gomoku-board');
  board.dataset.e2e = 'gomoku-board';
  const grid = element('div', 'gomoku-grid');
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
      button.setAttribute('aria-label', pointLabel(row, col, '空'));
      cells.push(button);
      tile.append(button);
      line.append(tile);
    }
    grid.append(line);
  }
  board.append(drawLines(), grid);
  layout.append(seats, board);
  ui.field.append(layout);

  let cursor = (SIZE ** 2 - 1) / 2;
  let pending;
  cells[cursor].tabIndex = 0;

  function select(index) {
    if (cursor === index) return;
    cells[cursor].tabIndex = -1;
    cursor = index;
    cells[cursor].tabIndex = 0;
  }

  function syncTurn() {
    const finished = state.winner || state.draw;
    board.dataset.turn = finished ? 'ended' : color(state.turn);
    board.dataset.moves = String(state.moves);
    grid.setAttribute('aria-disabled', String(finished || state.turn === WHITE));
    human.setAttribute('aria-current', String(!finished && state.turn === BLACK));
    computer.setAttribute('aria-current', String(!finished && state.turn === WHITE));
    ui.setStatus(finished ? (state.draw ? '和棋' : state.winner === BLACK ? '你胜' : '电脑胜') :
      state.turn === BLACK ? '轮到你' : '电脑思考');
  }

  function move(index) {
    const previous = state.lastMove;
    const side = state.turn;
    if (!playMove(state, index)) return;

    if (previous !== -1) delete cells[previous].dataset.last;
    const point = cells[index];
    point.dataset.stone = color(side);
    point.dataset.last = 'true';
    point.setAttribute('aria-disabled', 'true');
    point.setAttribute('aria-label', pointLabel(Math.floor(index / SIZE), index % SIZE, stoneName(side)));
    ui.play('move');
    syncTurn();

    if (state.winner || state.draw) {
      for (const placed of state.winningLine) cells[placed].dataset.win = 'true';
      pending = setTimeout(() => {
        pending = undefined;
        ui.play('end');
        ui.result({
          title: state.draw ? '和棋' : state.winner === BLACK ? '你胜' : '电脑胜',
          rows: [['落子', String(state.moves)]],
        });
      }, 460);
    } else if (state.turn === WHITE) {
      pending = setTimeout(() => {
        pending = undefined;
        move(chooseMove(state, mode).index);
      }, 180);
    }
  }

  grid.addEventListener('focusin', event => {
    if (event.target.matches('.gomoku-point')) select(Number(event.target.dataset.index));
  });
  grid.addEventListener('click', event => {
    const button = event.target.closest('.gomoku-point');
    if (!button || state.turn !== BLACK || state.winner || state.draw) return;
    const index = Number(button.dataset.index);
    select(index);
    move(index);
  });
  grid.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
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
  syncTurn();

  return () => {
    clearTimeout(pending);
    layout.remove();
  };
}
