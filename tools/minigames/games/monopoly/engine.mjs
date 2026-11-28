const property = (name, group, price, rent, build) => ({ kind: 'property', name, group, price, rent, build });
const event = { kind: 'event', name: '机缘' };

export const BOARD = Object.freeze([
  { kind: 'start', name: '起点' },
  property('青竹巷', 0, 80, 18, 70),
  property('柳溪街', 0, 100, 22, 70),
  event,
  property('丹霞街', 1, 120, 26, 90),
  property('赤霞坊', 1, 140, 30, 90),
  { kind: 'tax', name: '地税', amount: 90 },
  property('碧水湾', 2, 140, 30, 100),
  property('镜湖岸', 2, 160, 34, 100),
  event,
  property('银杏街', 3, 160, 34, 110),
  property('长乐巷', 3, 180, 38, 110),
  { kind: 'rest', name: '驿亭' },
  property('月华坊', 4, 180, 38, 120),
  property('流云台', 4, 200, 42, 120),
  event,
  property('朱雀街', 5, 200, 42, 130),
  property('凤仪楼', 5, 220, 46, 130),
  { kind: 'tax', name: '商税', amount: 150 },
  property('望星阁', 6, 220, 46, 145),
  property('天河街', 6, 240, 50, 145),
  event,
  property('白玉坊', 7, 260, 54, 160),
  property('太清街', 7, 280, 58, 160),
].map(Object.freeze));

export const MAX_ROUNDS = 20;
export const START_BONUS = 180;
const START_CASH = 1000;
const MAX_LEVEL = 2;
const RENT_MULTIPLIER = [2, 4, 8];
const EVENTS = [
  ['拾得宝匣', 160], ['商会分红', 110], ['旅途补助', 70],
  ['驿道修缮', -80], ['货物损耗', -130], ['商会摊费', -180],
];
const GROUPS = Array.from({ length: 8 }, (_, group) => BOARD.flatMap((tile, i) => tile.group === group ? [i] : []));
const DICE_WAYS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];

export function createGame() {
  return {
    players: Array.from({ length: 4 }, () => ({ cash: START_CASH, position: 0, bankrupt: false })),
    deeds: BOARD.map(tile => tile.kind === 'property' ? { owner: null, level: 0 } : null),
    seat: 0, round: 1, phase: 'roll', dice: null, upgraded: false, result: null,
  };
}

function ownsGroup(state, seat, tile) {
  return GROUPS[BOARD[tile].group].every(index => state.deeds[index].owner === seat);
}

export function rentAt(state, tile) {
  const deed = state.deeds[tile];
  if (deed.owner === null) return BOARD[tile].rent;
  return BOARD[tile].rent * (ownsGroup(state, deed.owner, tile) ? RENT_MULTIPLIER[deed.level] : 1);
}

// 资产按本金计价，买地和升级只在现金与地契账面值之间转换。
export function assetValue(state, seat) {
  return state.deeds.reduce((sum, deed, index) => deed?.owner === seat
    ? sum + BOARD[index].price + deed.level * BOARD[index].build : sum, state.players[seat].cash);
}

function upgradeActions(state) {
  if (state.upgraded) return [];
  const seat = state.seat;
  return state.deeds.flatMap((deed, tile) => deed?.owner === seat && deed.level < MAX_LEVEL
    && state.players[seat].cash >= BOARD[tile].build && ownsGroup(state, seat, tile) ? [{ type: 'upgrade', tile }] : []);
}

export function legalActions(state) {
  if (state.phase === 'roll') return [{ type: 'roll' }];
  if (state.phase === 'purchase') return [{ type: 'buy' }, { type: 'pass' }];
  if (state.phase === 'manage') return [...upgradeActions(state), { type: 'end' }];
  return [];
}

function finish(state, reason, survivors) {
  const ranking = state.players.map((player, seat) => ({ seat, bankrupt: player.bankrupt, assets: assetValue(state, seat) }))
    .sort((a, b) => b.assets - a.assets);
  ranking.forEach((entry, index) => {
    entry.rank = ranking[index - 1]?.assets === entry.assets ? ranking[index - 1].rank : index + 1;
  });
  const winners = reason === 'survivor' ? survivors : ranking.filter(entry => entry.rank === 1).map(entry => entry.seat);
  state.phase = 'finished';
  state.result = { reason, winners, ranking };
}

function nextTurn(state) {
  const survivors = state.players.flatMap((player, seat) => player.bankrupt ? [] : [seat]);
  if (survivors.length === 1) {
    finish(state, 'survivor', survivors);
    return;
  }
  const followingSeat = survivors.find(seat => seat > state.seat);
  // 只有最后一个仍可行动的座位结算完毕，才结束这一轮。
  if (followingSeat === undefined && state.round === MAX_ROUNDS) {
    finish(state, 'round-limit', survivors);
    return;
  }
  if (followingSeat === undefined) state.round += 1;
  state.seat = followingSeat ?? survivors[0];
  state.phase = 'roll';
  state.upgraded = false;
}

function pay(state, amount, creditor, effect, effects) {
  const { seat } = state;
  const player = state.players[seat];
  const paid = Math.min(player.cash, amount);
  player.cash -= paid;
  if (creditor !== null) state.players[creditor].cash += paid;
  effects.push({ ...effect, seat, amount, paid, creditor });
  if (paid === amount) return;

  // 不抵押、不折现；未缴足时现金交给收款方，所有地契和升级归银行清空。
  player.bankrupt = true;
  for (const deed of state.deeds) {
    if (deed?.owner === seat) {
      deed.owner = null;
      deed.level = 0;
    }
  }
  effects.push({ type: 'bankruptcy', seat });
  nextTurn(state);
}

function roll(state, random, effects) {
  const { seat } = state;
  const player = state.players[seat];
  const from = player.position;
  const dice = [Math.floor(random() * 6) + 1, Math.floor(random() * 6) + 1];
  const steps = dice[0] + dice[1];
  const to = (from + steps) % BOARD.length;
  state.dice = dice;
  player.position = to;
  state.phase = 'manage';
  effects.push({ type: 'move', seat, from, to, steps, dice });
  if (from + steps >= BOARD.length) {
    player.cash += START_BONUS;
    effects.push({ type: 'start', seat, amount: START_BONUS });
  }

  const tile = BOARD[to];
  if (tile.kind === 'tax') pay(state, tile.amount, null, { type: 'tax' }, effects);
  if (tile.kind === 'event') {
    const [name, delta] = EVENTS[Math.floor(random() * EVENTS.length)];
    if (delta < 0) {
      pay(state, -delta, null, { type: 'event', name, delta }, effects);
    } else {
      player.cash += delta;
      effects.push({ type: 'event', seat, name, delta });
    }
  }
  if (tile.kind === 'property') {
    const { owner } = state.deeds[to];
    if (owner === null && player.cash >= tile.price) state.phase = 'purchase';
    if (owner !== null && owner !== seat) pay(state, rentAt(state, to), owner, { type: 'rent' }, effects);
  }
}

// 随机源只在实际掷骰／抽取事件时读取。玩家和人机提交同一种合法操作。
export function applyAction(state, action, random = Math.random) {
  if (!legalActions(state).some(legal => legal.type === action.type && legal.tile === action.tile)) {
    throw new RangeError(`不能在 ${state.phase} 阶段执行 ${action.type}`);
  }
  const effects = [];
  const { seat } = state;
  const player = state.players[seat];
  switch (action.type) {
    case 'roll':
      roll(state, random, effects);
      break;
    case 'buy': {
      const tile = player.position;
      player.cash -= BOARD[tile].price;
      state.deeds[tile].owner = seat;
      state.phase = 'manage';
      effects.push({ type: 'buy', seat, tile, amount: BOARD[tile].price });
      break;
    }
    case 'pass':
      state.phase = 'manage';
      break;
    case 'upgrade': {
      const { tile } = action;
      player.cash -= BOARD[tile].build;
      state.deeds[tile].level += 1;
      state.upgraded = true;
      effects.push({ type: 'upgrade', seat, tile, amount: BOARD[tile].build, level: state.deeds[tile].level });
      break;
    }
    case 'end':
      nextTurn(state);
      break;
  }
  return effects;
}

function rentIncrease(state, tile) {
  return BOARD[tile].rent * RENT_MULTIPLIER[state.deeds[tile].level + 1] - rentAt(state, tile);
}

function hardReserve(state) {
  const { position } = state.players[state.seat];
  const worstEventFee = -Math.min(...EVENTS.map(([, delta]) => delta));
  let peak = 0;
  for (let steps = 2; steps <= 12; steps += 1) {
    const index = (position + steps) % BOARD.length;
    const tile = BOARD[index];
    const deed = state.deeds[index];
    let bill = 0;
    if (tile.kind === 'tax') bill = tile.amount;
    if (tile.kind === 'event') bill = worstEventFee;
    if (deed && deed.owner !== null && deed.owner !== state.seat) bill = rentAt(state, index);
    const startIncome = position + steps >= BOARD.length ? START_BONUS : 0;
    peak = Math.max(peak, bill - startIncome);
  }
  return Math.max(120, peak + 35);
}

function expectedVisits(state) {
  const visits = BOARD.map(() => 0);
  const futureRounds = MAX_ROUNDS - state.round;
  for (const [seat, player] of state.players.entries()) {
    if (seat === state.seat || player.bankrupt) continue;
    const rollsLeft = futureRounds + (seat > state.seat ? 1 : 0);
    if (rollsLeft === 0) continue;
    for (let tile = 0; tile < BOARD.length; tile += 1) visits[tile] += (rollsLeft - 1) / BOARD.length;
    for (let steps = 2; steps <= 12; steps += 1) {
      visits[(player.position + steps) % BOARD.length] += DICE_WAYS[steps] / 36;
    }
  }
  return visits;
}

function purchaseYield(state, tile, visits) {
  const land = BOARD[tile];
  const mate = GROUPS[land.group].find(index => index !== tile);
  const mateOwner = state.deeds[mate].owner;
  const plain = visits[tile] * land.rent;
  const mateIncome = visits[mate] * BOARD[mate].rent;
  // 凑组立即提高两块地的租金；尚空的同组地只给部分潜力，不能当作已到手。
  const value = mateOwner === state.seat ? plain * 2 + mateIncome
    : mateOwner === null ? plain + 0.35 * (plain + mateIncome) : plain;
  return value / land.price;
}

export function chooseAction(state, mode) {
  const legal = legalActions(state);
  if (legal.length < 2) return legal[0] ?? null;
  if (mode === 'easy') return legal[0];

  const hard = mode === 'hard';
  const reserve = hard ? hardReserve(state) : 160;
  const { position, cash } = state.players[state.seat];
  if (!hard && state.phase === 'purchase') return cash - BOARD[position].price >= reserve ? legal[0] : legal[1];

  const visits = hard ? expectedVisits(state) : null;
  const upgrades = state.phase === 'manage' ? legal.slice(0, -1) : upgradeActions(state);
  let best = null;
  let bestYield = 0;
  for (const candidate of upgrades) {
    const cost = BOARD[candidate.tile].build;
    if (cash - cost < reserve) continue;
    const income = rentIncrease(state, candidate.tile) * (hard ? visits[candidate.tile] : 1);
    if (income / cost > bestYield) {
      bestYield = income / cost;
      best = candidate;
    }
  }
  if (state.phase === 'manage') return best && (!hard || bestYield >= 0.2) ? best : legal.at(-1);

  const afterBuy = cash - BOARD[position].price;
  const landYield = purchaseYield(state, position, visits);
  const savesForUpgrade = best && bestYield > landYield && afterBuy - BOARD[best.tile].build < reserve;
  return afterBuy >= reserve && landYield >= 0.2 && !savesForUpgrade ? legal[0] : legal[1];
}
