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
const DIE_AXES = [[0, 0], [0, 0], [0, 90], [90, 0], [-90, 0], [0, -90], [0, 180]];
const GOLD = '#f4d78b', INCOME = '#75e9ba', EXPENSE = '#f59580', EVENT = '#d3b0ff';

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

function chipRect(node) {
  const rect = node.getBoundingClientRect();
  return { left: rect.left + rect.width / 2 - 20, top: rect.top + rect.height / 2 - 9, width: 40, height: 18 };
}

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
      <div class="monopoly-hub">
        <div class="monopoly-round">
          <span class="monopoly-counter" data-e2e="monopoly-round"></span>
          <span class="monopoly-dice" data-e2e="monopoly-dice" role="img"></span>
        </div>
        <div class="monopoly-deed" id="monopoly-detail" data-e2e="monopoly-detail">
          <strong class="monopoly-deed-name"></strong>
          <span class="monopoly-deed-meta"></span>
        </div>
        <div class="monopoly-log" data-e2e="monopoly-log" role="status"></div>
        <div class="monopoly-actions" role="group" aria-label="回合操作" tabindex="-1">
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="roll">掷骰</button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="buy"><span>买地</span><span class="monopoly-action-cost" hidden></span></button>
          <button type="button" class="monopoly-action" data-e2e="pass">略过</button>
          <button type="button" class="monopoly-action monopoly-primary" data-e2e="upgrade"><span>升级</span><span class="monopoly-action-cost" hidden></span></button>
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
  const pawns = SEAT_COLORS.map((color, seat) => {
    const pawn = document.createElement('span');
    pawn.className = 'monopoly-pawn';
    pawn.dataset.e2e = 'monopoly-pawn';
    pawn.dataset.seat = seat;
    pawn.style.setProperty('--monopoly-player', color);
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
  const cells = BOARD.map((tile, index) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'monopoly-tile';
    cell.dataset.e2e = 'monopoly-tile';
    cell.dataset.tile = index;
    cell.dataset.kind = tile.kind;
    cell.setAttribute('aria-controls', 'monopoly-detail');
    const [x, y] = gridPosition(index);
    cell.style.gridArea = `${y + 1} / ${x + 1}`;
    if (tile.kind === 'property') cell.style.setProperty('--monopoly-group', GROUP_COLORS[tile.group]);
    cell.innerHTML = `<span class="monopoly-tile-name">${tile.name}</span><span class="monopoly-tile-value">${cellValue(tile)}</span><span class="monopoly-tile-cues" aria-hidden="true"></span><span class="monopoly-level" aria-hidden="true"></span>`;
    cell.addEventListener('click', () => {
      if (inactive()) return;
      inspected = index;
      renderDetail();
      renderControls();
    });
    board.append(cell);
    return { cell, level: cell.lastElementChild, flash: mountFlash(cell) };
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

  function renderControls() {
    const { phaseActions, enabled, upgradeable } = turnControls(state, selectedTile(), moving);
    actionRow.setAttribute('aria-busy', String(moving));
    for (const button of actions) {
      const type = button.dataset.e2e;
      button.disabled = !enabled.some(action => action.type === type);
      // 动画期间只锁住现有按钮，不提前显示下一阶段（例如掷骰尚未落格时的买地）。
      if (!moving) button.hidden = !phaseActions.some(action => action.type === type);
    }
    if (!moving) {
      const purchase = state.phase === 'purchase' ? BOARD[state.players[state.seat].position] : undefined;
      setActionTarget(buyButton, '买地', purchase, purchase?.price);
      const upgrade = enabled.find(action => action.type === 'upgrade');
      const tile = upgrade && BOARD[upgrade.tile];
      setActionTarget(upgradeButton, '升级', tile, tile?.build);
    }
    cells.forEach(({ cell }, index) => {
      const available = upgradeable.includes(index);
      cell.toggleAttribute('data-upgradeable', available);
      cell.setAttribute('aria-label', `${cell.title}${available ? ' · 可升级' : ''}`);
    });
  }

  function render() {
    root.dataset.phase = state.phase;
    counter.textContent = `第 ${state.round}/${MAX_ROUNDS} 轮`;
    renderDice();
    const holdings = [0, 0, 0, 0];
    cells.forEach((view, index) => {
      const { cell, level } = view;
      const deed = state.deeds[index];
      const tile = BOARD[index];
      cell.toggleAttribute('data-landed', landed === index);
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
        level.textContent = '◆'.repeat(deed.level);
        const owner = deed.owner === null ? '无主' : `${seatName(deed.owner)} ${deed.level} 级`;
        view.detail = `地价 ${tile.price} · 租金 ${rentAt(state, index)} · ${owner}`;
      } else {
        view.detail = tile.kind === 'start' || tile.kind === 'tax' ? cellValue(tile) : '';
      }
      cell.title = view.detail ? `${tile.name} · ${view.detail}` : tile.name;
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

  async function tumbleDice(fx, previous, values, pace) {
    await Promise.all(diceCubes.map(async ({ die, cube }, index) => {
      if (index) await fx.wait(84 * pace);
      if (fx.cancelled) return;
      die.setAttribute('data-rolling', '');
      const direction = index ? -1 : 1;
      const [pitch, yaw] = DIE_AXES[previous?.[index] ?? 0];
      const [targetPitch, targetYaw] = DIE_AXES[values[index]];
      const endPitch = 720 * direction - targetPitch, endYaw = 720 * direction - targetYaw;
      await fx.animate(cube, [
        { transform: diePose(-pitch, -yaw), offset: 0 },
        { transform: diePose(-pitch + 156 * direction, -yaw + 118 * direction, 25 * direction, index ? 14 : -6, -31, 1.16), offset: .29 },
        { transform: diePose(endPitch - 175 * direction, endYaw - 144 * direction, -17 * direction, index ? 18 : -8, -19, 1.22), offset: .64 },
        { transform: diePose(endPitch + 12 * direction, endYaw - 14 * direction, 7 * direction, -3 * direction, 4, .93), offset: .88 },
        { transform: diePose(endPitch, endYaw), offset: 1 },
      ], { duration: (index ? 505 : 440) * pace, easing: 'ease-out' });
      if (!fx.cancelled) setDie(index, values[index]);
    }));
    if (!fx.cancelled) renderDice();
  }

  function animateTransfer(fx, effect, tile, pace, delay = 0) {
    const actor = badges[effect.seat];
    const lot = cells[tile];
    const income = effect.type === 'start' || (effect.type === 'event' && effect.delta > 0);
    const creditor = effect.type === 'rent' ? badges[effect.creditor] : null;
    // 不足额时 paid（包括零）是本次唯一实际支付额；租金只飞一枚筹码到收款方。
    const amount = effect.paid ?? effect.amount ?? effect.delta;
    const duration = 300 * pace;
    const arrival = delay + (amount > 0 ? duration - 20 : 0);
    const mark = effect.type === 'upgrade' ? '◆'.repeat(effect.level) : { start: '✧', buy: '◇', event: '✦', tax: '−' }[effect.type];
    const lotColor = effect.type === 'event' ? EVENT : effect.type === 'tax' ? EXPENSE : GOLD;
    const cues = [
      light(fx, lot.flash, { kind: effect.type, color: lotColor, delay: income || creditor ? delay : arrival, duration: 246 * pace, mark }),
      light(fx, actor.flash, { kind: income ? 'credit' : 'debit', color: income ? INCOME : EXPENSE, delay: income ? arrival : delay, duration: 218 * pace }),
    ];
    if (amount > 0) {
      const chip = document.createElement('span');
      chip.className = 'monopoly-motion-chip';
      chip.dataset.e2e = 'monopoly-chip';
      chip.dataset.effect = effect.type;
      chip.dataset.amount = amount;
      chip.textContent = `${income ? '+' : creditor ? '' : '−'}${amount}`;
      chip.style.color = income ? INCOME : creditor ? GOLD : EXPENSE;
      const from = income ? lot.cell : actor.cash;
      const to = income ? actor.cash : creditor ? creditor.cash : lot.cell;
      cues.push(fx.fly(chip, chipRect(from), chipRect(to), { duration, delay, lift: 26, tilt: income ? 12 : -12, fromScale: .76, toScale: .9 }));
      if (creditor) cues.push(light(fx, creditor.flash, { kind: 'credit', color: INCOME, delay: arrival, duration: 218 * pace }));
    }
    return Promise.all(cues);
  }

  async function hopBoard(fx, move, start, pace) {
    const pawn = pawns[move.seat];
    const pawnRect = pawn.getBoundingClientRect();
    const area = pieces.getBoundingClientRect();
    const [fromX, fromY] = gridPosition(move.from);
    const lift = Math.min(19, area.height / 24);
    const stepTime = 91 * pace;
    const keyframes = [{ offset: 0, transform: pawnPose(0, 0), easing: 'ease-out' }];
    const cues = [];
    let lastX = 0, lastY = 0;
    for (let step = 0; step < move.steps; step += 1) {
      const index = (move.from + step + 1) % BOARD.length;
      const [x, y] = gridPosition(index);
      const dx = (x - fromX) * area.width / 7, dy = (y - fromY) * area.height / 7;
      const final = step + 1 === move.steps;
      keyframes.push(
        { offset: (step + .45) / move.steps, transform: pawnPose((lastX + dx) / 2, (lastY + dy) / 2 - lift, 1.12, 1.23, Math.sign(dx - lastX) * 16), easing: 'ease-in' },
        { offset: (step + .82) / move.steps, transform: pawnPose(dx, dy, 1.32, .77), easing: 'ease-out' },
        { offset: (step + 1) / move.steps, transform: pawnPose(dx, dy), easing: 'ease-out' },
      );
      const delay = (step + .82) * stepTime;
      if (index === 0 && start) cues.push(animateTransfer(fx, start, index, pace, delay));
      else cues.push(light(fx, cells[index].flash, {
        kind: final ? 'land' : 'step', color: final ? GOLD : SEAT_COLORS[move.seat], duration: (final ? 170 : 120) * pace, delay,
      }));
      if (final) {
        const rect = { left: pawnRect.left + dx, top: pawnRect.top + dy, width: pawnRect.width, height: pawnRect.height };
        cues.push(fx.burst(rect, { color: GOLD, count: 3, radius: Math.max(12, pawnRect.width * 1.8), duration: 170 * pace, delay }));
      }
      lastX = dx;
      lastY = dy;
    }
    // 格距只在起跳前测量；每格的抬升、压缩和余波走 transform / opacity。
    cues.push(fx.animate(pawn, keyframes, { duration: move.steps * stepTime }).then(() => {
      if (!fx.cancelled) Object.assign(pawn.style, piecePosition(move.to, move.seat));
    }));
    await Promise.all(cues);
  }

  function animateBankruptcy(fx, seat, pace) {
    const pawn = pawns[seat], duration = 310 * pace;
    return Promise.all([
      light(fx, badges[seat].flash, { kind: 'bankruptcy', color: EXPENSE, duration, mark: '×' }),
      fx.animate(pawn, [
        { transform: pawnPose(0, 0, 1, 1), opacity: 1 },
        { transform: pawnPose(0, -3, 1.36, 1.36, -23), opacity: 1, offset: .3 },
        { transform: pawnPose(0, 5, .22, .22, 35), opacity: 0 },
      ], { duration, easing: 'ease-in-out' }).then(() => { if (!fx.cancelled) pawn.hidden = true; }),
    ]);
  }

  function advance() {
    if (inactive()) return;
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
      timer = setTimeout(() => {
        timer = undefined;
        if (!inactive()) void run(chooseAction(state, mode));
      }, state.phase === 'roll' ? 260 : 140);
    }
  }

  async function run(action) {
    if (moving || inactive()) return;
    const previousDice = state.dice;
    const pace = state.seat === 0 ? 1 : .78;
    const effects = applyAction(state, action);
    const move = effects.find(effect => effect.type === 'move');
    try {
      if (effects.length) {
        moving = true;
        root.setAttribute('data-moving', '');
        renderControls();
        if (move) {
          ui.play('move');
          ui.setStatus(`${seatName(move.seat)} · 掷出 ${move.dice.join(' + ')}`);
        } else {
          ui.setStatus(`${seatName(effects[0].seat)} · 结算中`);
        }
        await ui.motion.run(async fx => {
          if (fx.cancelled) return;
          const start = effects.find(effect => effect.type === 'start');
          if (move) {
            await tumbleDice(fx, previousDice, move.dice, pace);
            if (!fx.cancelled) await hopBoard(fx, move, start, pace);
          }
          for (const effect of effects) {
            if (fx.cancelled) break;
            if (effect === move || effect === start) continue;
            if (effect.type === 'bankruptcy') await animateBankruptcy(fx, effect.seat, pace);
            else await animateTransfer(fx, effect, effect.tile ?? move.to, pace);
          }
        });
      }
    } finally {
      // 播完与中断共用一次收尾；旧局不得回填状态、日志或预约下一席。
      if (!inactive()) {
        moving = false;
        root.removeAttribute('data-moving');
        if (move) landed = move.to;
        showEffects(effects);
        render();
        advance();
      }
    }
  }

  for (const button of actions) button.addEventListener('click', event => {
    if (inactive() || button.disabled || event.detail > 1) return;
    const { enabled } = turnControls(state, selectedTile(), moving);
    const action = enabled.find(candidate => candidate.type === button.dataset.e2e);
    if (!action) return;
    // 用键盘操作后把焦点留在操作区，不自动把长按 Enter 送进下一阶段。
    if (event.detail === 0 && root.ownerDocument.activeElement === button) actionRow.focus({ preventScroll: true });
    void run(action);
  });
  ui.field.append(root);
  render();
  return () => {
    closed = true;
    clearTimeout(timer);
    ui.motion.cancel();
    root.remove();
  };
}
