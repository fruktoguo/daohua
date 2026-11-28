import { applyAction, BOARD, chooseAction, createGame, legalActions, MAX_ROUNDS, rentAt, START_BONUS } from './engine.mjs';

export const game = {
  title: '大富翁',
  modeLabel: '难度',
  options: [{ value: 'easy', label: '简单' }, { value: 'normal', label: '普通' }, { value: 'hard', label: '困难' }],
  defaultMode: 'normal',
};

const SEAT_COLORS = ['#f5ca75', '#5de3c7', '#a8bdf8', '#f09ab4'];
const GROUP_COLORS = ['#ad7755', '#b1db82', '#e7916a', '#61c6ab', '#be9edc', '#ed777e', '#d7bd68', '#83b7ea'];
const DOTS = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];

function gridPosition(index) {
  if (index <= 6) return [6 - index, 6];
  if (index <= 12) return [0, 12 - index];
  if (index <= 18) return [index - 12, 0];
  return [6, index - 18];
}

function piecePosition(tile, seat) {
  const [x, y] = gridPosition(tile);
  return { left: `${(x + 0.5 + (seat - 1.5) * 0.18) / 7 * 100}%`, top: `${(y + 0.83) / 7 * 100}%` };
}

function cellValue(tile) {
  if (tile.kind === 'property') return `${tile.price}`;
  if (tile.kind === 'tax') return `−${tile.amount}`;
  if (tile.kind === 'start') return `+${START_BONUS}`;
  return tile.kind === 'event' ? '✦' : '·';
}

export function mountGame(ui, mode) {
  const state = createGame();
  const root = document.createElement('section');
  root.className = 'monopoly-table';
  root.innerHTML = `
    <div class="monopoly-seats" aria-label="玩家"></div>
    <div class="monopoly-board" data-e2e="monopoly-board" role="group" aria-label="地产棋盘">
      <div class="monopoly-hub">
        <div class="monopoly-round">
          <span class="monopoly-counter" data-e2e="monopoly-round"></span>
          <span class="monopoly-dice" data-e2e="monopoly-dice" role="img"></span>
        </div>
        <div class="monopoly-deed" data-e2e="monopoly-detail">
          <strong class="monopoly-deed-name"></strong>
          <span class="monopoly-deed-meta"></span>
        </div>
        <div class="monopoly-log" data-e2e="monopoly-log" role="status"></div>
        <div class="monopoly-actions">
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="roll">掷骰</button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="buy">买地</button>
          <button type="button" class="monopoly-action" data-e2e="pass">略过</button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="upgrade">升级</button>
          <button type="button" class="monopoly-action" data-e2e="end">结束回合</button>
        </div>
      </div>
      <div class="monopoly-pieces" aria-hidden="true"></div>
    </div>`;
  const find = selector => root.querySelector(selector);
  const seats = find('.monopoly-seats');
  const board = find('.monopoly-board');
  const pieces = find('.monopoly-pieces');
  const counter = find('.monopoly-counter');
  const dice = find('.monopoly-dice');
  const deedName = find('.monopoly-deed-name');
  const deedMeta = find('.monopoly-deed-meta');
  const log = find('.monopoly-log');
  const actions = [...find('.monopoly-actions').children];
  const upgradeButton = actions.find(button => button.dataset.e2e === 'upgrade');
  const seatName = seat => ui.players[seat].name;
  const diceFaces = [0, 1].map(() => {
    const die = document.createElement('span');
    die.className = 'monopoly-die';
    die.innerHTML = '<i class="monopoly-pip"></i>'.repeat(9);
    dice.append(die);
    return [...die.children];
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
    return { badge, cash: badge.querySelector('.monopoly-cash'), holdings: badge.querySelector('.monopoly-holdings') };
  });
  const pawns = SEAT_COLORS.map((color, seat) => {
    const pawn = document.createElement('span');
    pawn.className = 'monopoly-pawn';
    pawn.dataset.e2e = 'monopoly-pawn';
    pawn.dataset.seat = seat;
    pawn.style.setProperty('--monopoly-player', color);
    pieces.append(pawn);
    return pawn;
  });

  let selected = 0;
  let landed = 0;
  let timer;
  let animation;
  let moving = false;
  let closed = false;
  let resultShown = false;
  let selectedUpgrade;
  const cells = BOARD.map((tile, index) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'monopoly-tile';
    cell.dataset.e2e = 'monopoly-tile';
    cell.dataset.tile = index;
    cell.dataset.kind = tile.kind;
    const [x, y] = gridPosition(index);
    cell.style.gridArea = `${y + 1} / ${x + 1}`;
    if (tile.kind === 'property') cell.style.setProperty('--monopoly-group', GROUP_COLORS[tile.group]);
    cell.innerHTML = `<span class="monopoly-tile-name">${tile.name}</span><span class="monopoly-tile-value">${cellValue(tile)}</span><span class="monopoly-level" aria-hidden="true"></span>`;
    cell.addEventListener('click', () => {
      if (moving || closed) return;
      selected = index;
      renderDetail();
      renderControls();
    });
    board.append(cell);
    return { cell, level: cell.lastElementChild };
  });

  function renderDice() {
    const values = state.dice ?? [0, 0];
    diceFaces.forEach((face, i) => face.forEach((dot, index) => { dot.dataset.on = DOTS[values[i]].includes(index); }));
    dice.setAttribute('aria-label', state.dice ? `骰子 ${values.join(' 点、')} 点` : '尚未掷骰');
  }

  function renderDetail() {
    const tile = BOARD[selected];
    const deed = state.deeds[selected];
    deedName.textContent = tile.name;
    if (tile.kind === 'property') {
      const owner = deed.owner === null ? '无主' : seatName(deed.owner);
      deedMeta.textContent = `地价 ${tile.price} · 租金 ${rentAt(state, selected)} · ${owner}${deed.level ? ` ${deed.level} 级` : ''}`;
    } else {
      deedMeta.textContent = tile.kind === 'start' || tile.kind === 'tax' ? cellValue(tile) : '';
    }
    cells.forEach(({ cell }, index) => cell.setAttribute('aria-pressed', String(index === selected)));
  }

  function renderControls() {
    const playable = state.seat === 0 && !moving ? legalActions(state) : [];
    const upgrades = playable.filter(action => action.type === 'upgrade');
    selectedUpgrade = upgrades.find(action => action.tile === selected) ?? upgrades[0];
    if (selectedUpgrade) {
      const tile = BOARD[selectedUpgrade.tile];
      upgradeButton.textContent = `升级 ${tile.name}`;
      upgradeButton.title = `花费 ${tile.build}`;
    }
    for (const button of actions) button.hidden = !playable.some(action => action.type === button.dataset.e2e);
    const available = new Set(upgrades.map(action => action.tile));
    cells.forEach(({ cell }, index) => cell.toggleAttribute('data-upgradeable', available.has(index)));
  }

  function render() {
    counter.textContent = `第 ${state.round}/${MAX_ROUNDS} 轮`;
    renderDice();
    const holdings = [0, 0, 0, 0];
    cells.forEach(({ cell, level }, index) => {
      const deed = state.deeds[index];
      const tile = BOARD[index];
      cell.toggleAttribute('data-landed', landed === index);
      if (deed) {
        if (deed.owner === null) {
          delete cell.dataset.owner;
          cell.style.removeProperty('--monopoly-owner');
        } else {
          holdings[deed.owner] += 1;
          cell.dataset.owner = deed.owner;
          cell.style.setProperty('--monopoly-owner', SEAT_COLORS[deed.owner]);
        }
        level.textContent = '◆'.repeat(deed.level);
        const owner = deed.owner === null ? '无主' : seatName(deed.owner);
        cell.title = `${tile.name} · 地价 ${tile.price} · 租金 ${rentAt(state, index)} · ${owner}${deed.level ? ` · ${deed.level} 级` : ''}`;
      } else {
        cell.title = `${tile.name} ${cellValue(tile)}`;
      }
      cell.setAttribute('aria-label', `${cell.title}${landed === index ? ' · 当前落点' : ''}`);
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
      Object.assign(pawns[seat].style, piecePosition(player.position, seat));
    });
    renderDetail();
    renderControls();
    if (!state.result) {
      const phase = { roll: '待掷骰', purchase: '看地契', manage: '待结束' }[state.phase];
      ui.setStatus(`${seatName(state.seat)} · ${phase}`);
    }
  }

  function showEffects(effects) {
    const main = effects.filter(effect => effect.type !== 'move');
    if (main.length === 0) {
      const move = effects.find(effect => effect.type === 'move');
      if (move) log.textContent = `${seatName(move.seat)} · ${BOARD[move.to].name}`;
      return;
    }
    const actor = seatName(main[0].seat);
    log.textContent = `${actor} · ${main.map(effect => {
      switch (effect.type) {
        case 'start': return `起点 +${effect.amount}`;
        case 'tax': return `缴税 −${effect.paid}`;
        case 'rent': return `付租 −${effect.paid}`;
        case 'event': return `${effect.name} ${effect.delta > 0 ? `+${effect.delta}` : `−${effect.paid}`}`;
        case 'bankruptcy': return '破产';
        case 'buy': return `购入${BOARD[effect.tile].name} −${effect.amount}`;
        case 'upgrade': return `${BOARD[effect.tile].name}升至${effect.level}级 −${effect.amount}`;
      }
    }).join(' · ')}`;
    ui.play(main.some(effect => effect.type === 'buy') ? 'deal' : 'score');
  }

  function advance() {
    if (state.result) {
      if (resultShown) return;
      resultShown = true;
      const { winners, ranking, reason } = state.result;
      ui.setStatus(reason === 'survivor' ? `${seatName(winners[0])}独存` : `${MAX_ROUNDS} 轮结束`);
      ui.play('end');
      ui.result({
        title: winners.length === 1 ? `${seatName(winners[0])}获胜` : '平局',
        rows: ranking.map(({ seat, rank, assets, bankrupt }) => [`第 ${rank} · ${seatName(seat)}`, `${assets}${bankrupt ? ' · 破产' : ''}`]),
      });
    } else if (state.seat !== 0) {
      timer = setTimeout(() => run(chooseAction(state, mode)), state.phase === 'roll' ? 360 : 270);
    }
  }

  function run(action) {
    if (closed) return;
    const effects = applyAction(state, action);
    const move = effects.find(effect => effect.type === 'move');
    const complete = () => {
      animation?.cancel();
      animation = undefined;
      moving = false;
      root.removeAttribute('data-moving');
      if (move) selected = landed = move.to;
      showEffects(effects);
      render();
      advance();
    };
    if (!move) {
      complete();
      return;
    }
    ui.play('move');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      complete();
      return;
    }
    moving = true;
    root.setAttribute('data-moving', '');
    renderDice();
    renderControls();
    ui.setStatus(`${seatName(move.seat)} · 掷出 ${move.dice.join(' + ')}`);
    const duration = 110 + move.steps * 34;
    const path = Array.from({ length: move.steps + 1 }, (_, step) => piecePosition((move.from + step) % BOARD.length, move.seat));
    animation = pawns[move.seat].animate(path, { duration, fill: 'forwards' });
    timer = setTimeout(complete, duration);
  }

  for (const button of actions) button.addEventListener('click', () => {
    if (closed || moving || button.hidden || state.seat !== 0) return;
    const type = button.dataset.e2e;
    run(type === 'upgrade' ? selectedUpgrade : { type });
  });
  ui.field.append(root);
  render();
  return () => {
    closed = true;
    clearTimeout(timer);
    animation?.cancel();
    root.remove();
  };
}
