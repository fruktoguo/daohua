const property = (name, group, price, rent, build) => ({ kind: 'property', name, group, price, rent, build });
const event = { kind: 'event', name: '机缘' };

const OUTER_BOARD = [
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
];

export const OUTER_SIZE = OUTER_BOARD.length;
export const BOARD = Object.freeze([
  ...OUTER_BOARD,
  property('灵草铺', 8, 120, 30, 80),
  { kind: 'tax', name: '市集关', amount: 70 },
  property('百器铺', 8, 140, 34, 80),
  { kind: 'guild', name: '商会' },
  { kind: 'bank', name: '钱庄' },
  property('云锦楼', 9, 150, 35, 95),
  property('织霞坊', 9, 170, 39, 95),
  { kind: 'event', name: '云驿', art: 'inn' },
].map(Object.freeze));

export const BRANCHES = Object.freeze([
  { entry: 2, exit: 5, name: '市集内街', tiles: Object.freeze([24, 25, 26, 27]) },
  { entry: 14, exit: 17, name: '云坊内街', tiles: Object.freeze([28, 29, 30, 31]) },
].map(Object.freeze));

const FORKS = new Map(BRANCHES.map(branch => [branch.entry, branch]));
const NEXT = BOARD.map((_, tile) => (tile + 1) % OUTER_SIZE);
for (const { tiles, exit } of BRANCHES) {
  tiles.forEach((tile, index) => { NEXT[tile] = tiles[index + 1] ?? exit; });
}

export const MAX_ROUNDS = 20;
export const START_BONUS = 180;
const START_CASH = 1000;
const MAX_LEVEL = 2;
const RENT_MULTIPLIER = [2, 4, 8];
const EVENTS = [
  ['拾得宝匣', 160], ['商会分红', 110], ['旅途补助', 70],
  ['驿道修缮', -80], ['货物损耗', -130], ['商会摊费', -180],
];
const GROUPS = BOARD.reduce((groups, tile, index) => {
  if (tile.kind === 'property') (groups[tile.group] ??= []).push(index);
  return groups;
}, []);
const DICE_WAYS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];
const EVENT_FEE = -Math.min(...EVENTS.map(([, delta]) => delta));

export function createGame() {
  return {
    players: Array.from({ length: 4 }, () => ({ cash: START_CASH, position: 0, bankrupt: false })),
    deeds: BOARD.map(tile => tile.kind === 'property' ? { owner: null, level: 0 } : null),
    seat: 0, round: 1, phase: 'roll', dice: null, stepsLeft: 0, upgraded: false, result: null,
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
  if (state.phase === 'route') {
    const { position } = state.players[state.seat];
    return [NEXT[position], FORKS.get(position).tiles[0]].map(tile => ({ type: 'route', tile }));
  }
  if (state.phase === 'purchase') return [{ type: 'buy' }, { type: 'pass' }];
  if (state.phase === 'manage') return [...upgradeActions(state), { type: 'end' }];
  return [];
}

// 未选路时停在首个有余步的岔口；选路后走完这次骰点，不在同一回合再次停下。
function walk(from, steps, lane) {
  const path = [];
  let position = from;
  let picked = false;
  for (let i = 0; i < steps; i += 1) {
    const fork = !picked && FORKS.get(position);
    if (fork && lane === undefined) break;
    position = fork && lane === 'inner' ? fork.tiles[0] : NEXT[position];
    if (fork) picked = true;
    path.push(position);
  }
  return path;
}

export function routePlans(state) {
  if (state.phase !== 'route') return [];
  const { position } = state.players[state.seat];
  return legalActions(state).map((action, index) => {
    const path = walk(position, state.stepsLeft, index ? 'inner' : 'outer');
    return { action, name: index ? FORKS.get(position).name : '外街', path, to: path.at(-1) };
  });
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

function facilityIncome(state, tile, cash) {
  if (tile.kind === 'bank') return Math.max(0, Math.min(100, 300 - cash));
  const holdings = state.deeds.filter(deed => deed?.owner === state.seat).length;
  return Math.min(110, 35 + 15 * holdings);
}

function travel(state, path, steps, random, effects, dice) {
  const { seat } = state;
  const player = state.players[seat];
  const from = player.position;
  const to = path.at(-1) ?? from;
  player.position = to;
  state.stepsLeft = steps - path.length;
  state.phase = state.stepsLeft ? 'route' : 'manage';
  effects.push({ type: 'move', seat, from, to, path, ...(dice && { dice }) });
  if (path.includes(0)) {
    player.cash += START_BONUS;
    effects.push({ type: 'start', seat, amount: START_BONUS });
  }
  if (!state.stepsLeft) land(state, to, random, effects);
}

function land(state, to, random, effects) {
  const { seat } = state;
  const player = state.players[seat];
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
  if (tile.kind === 'bank' || tile.kind === 'guild') {
    const amount = facilityIncome(state, tile, player.cash);
    player.cash += amount;
    effects.push({ type: 'facility', seat, tile: to, amount, name: tile.name });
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
    case 'roll': {
      const dice = [Math.floor(random() * 6) + 1, Math.floor(random() * 6) + 1];
      state.dice = dice;
      const steps = dice[0] + dice[1];
      travel(state, walk(player.position, steps), steps, random, effects, dice);
      break;
    }
    case 'route': {
      const lane = action.tile === NEXT[player.position] ? 'outer' : 'inner';
      travel(state, walk(player.position, state.stepsLeft, lane), state.stepsLeft, random, effects);
      break;
    }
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

function expenseAt(state, index) {
  const tile = BOARD[index];
  const deed = state.deeds[index];
  if (tile.kind === 'tax') return tile.amount;
  if (tile.kind === 'event') return EVENT_FEE;
  return deed && deed.owner !== null && deed.owner !== state.seat ? rentAt(state, index) : 0;
}

function arrivals(position, steps) {
  const outer = walk(position, steps, 'outer');
  const inner = walk(position, steps, 'inner');
  const paths = outer.every((index, i) => index === inner[i]) ? [outer] : [outer, inner];
  return paths.map(path => ({ index: path.at(-1), bonus: path.includes(0) ? START_BONUS : 0 }));
}

function hardReserve(state, position = state.players[state.seat].position) {
  let peak = 0;
  for (let steps = 2; steps <= 12; steps += 1) {
    // 已知有岔路可避开时，不把昂贵落点当作这一骰必交的租金。
    const bills = arrivals(position, steps).map(({ index, bonus }) => expenseAt(state, index) - bonus);
    peak = Math.max(peak, Math.min(...bills));
  }
  return Math.max(120, peak + 35);
}

function expectedVisits(state) {
  const visits = BOARD.map(() => 0);
  const futureRounds = MAX_ROUNDS - state.round;
  const weight = OUTER_SIZE + (BOARD.length - OUTER_SIZE) / 2;
  for (const [seat, player] of state.players.entries()) {
    if (seat === state.seat || player.bankrupt) continue;
    const rollsLeft = futureRounds + (seat > state.seat ? 1 : 0);
    if (rollsLeft === 0) continue;
    for (let tile = 0; tile < BOARD.length; tile += 1) visits[tile] += (rollsLeft - 1) * (tile < OUTER_SIZE ? 1 : .5) / weight;
    for (let steps = 2; steps <= 12; steps += 1) {
      const options = arrivals(player.position, steps);
      for (const { index } of options) visits[index] += DICE_WAYS[steps] / (36 * options.length);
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

function chooseRoute(state, hard) {
  const { cash } = state.players[state.seat];
  const visits = hard ? expectedVisits(state) : null;
  let best;
  let bestScore = -Infinity;
  for (const { action, path, to } of routePlans(state)) {
    const tile = BOARD[to];
    const bonus = path.includes(0) ? START_BONUS : 0;
    const available = cash + bonus;
    const outcomes = tile.kind === 'event' ? EVENTS.map(([, delta]) => delta)
      : [tile.kind === 'bank' || tile.kind === 'guild' ? facilityIncome(state, tile, available) : -expenseAt(state, to)];
    // 只读公开可能收支；避免破产比买下一块地更重要。
    const net = outcomes.reduce((sum, delta) => sum + (available + delta < 0 ? -1600 : delta), 0) / outcomes.length;
    const reserve = hard ? hardReserve(state, to) : 160;
    const canBuy = state.deeds[to]?.owner === null && available >= tile.price;
    const chance = canBuy ? hard
      ? Math.min(90, purchaseYield(state, to, visits) * 55) * (available - tile.price >= reserve ? 1 : .3)
      : 32 : 0;
    const score = bonus + net + chance - (hard ? Math.max(0, reserve - available - net) * .45 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }
  return best;
}

export function chooseAction(state, mode) {
  const legal = legalActions(state);
  if (legal.length < 2) return legal[0] ?? null;
  if (mode === 'easy') return legal[0];

  const hard = mode === 'hard';
  if (state.phase === 'route') return chooseRoute(state, hard);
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
