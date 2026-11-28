const NUMERALS = '一二三四五六七八九';
export const WINDS = [...'东南西北'];
export const TILE_NAMES = [
  ...['万', '索', '筒'].flatMap(suit => [...NUMERALS].map(rank => rank + suit)),
  ...WINDS.map(wind => `${wind}风`), '红中', '发财', '白板',
];

const SEATS = [0, 1, 2, 3];
export const WALL_STACKS_PER_SIDE = 17;
export const WALL_SIZE = SEATS.length * WALL_STACKS_PER_SIDE * 2;
const PRIORITY = { hu: 3, peng: 2, gangOpen: 2, chi: 1, pass: 0 };
const countsOf = hand => {
  const counts = new Uint8Array(34);
  for (const tile of hand) counts[tile]++;
  return counts;
};
const distanceFrom = (from, seat) => (seat - from + 4) % 4;
const suited = tile => tile < 27;

function removeTiles(hand, tiles) {
  for (const tile of tiles) hand.splice(hand.indexOf(tile), 1);
}

function allSets(counts) {
  const first = counts.findIndex(Boolean);
  if (first === -1) return true;
  if (counts[first] >= 3) {
    counts[first] -= 3;
    const complete = allSets(counts);
    counts[first] += 3;
    if (complete) return true;
  }
  if (!suited(first) || first % 9 > 6 || !counts[first + 1] || !counts[first + 2]) return false;
  for (let tile = first; tile < first + 3; tile++) counts[tile]--;
  const complete = allSets(counts);
  for (let tile = first; tile < first + 3; tile++) counts[tile]++;
  return complete;
}

/** 七对按七种不同牌的对子计；四张同牌不拆作两个对子。 */
export function isWinning(hand, meldCount = 0) {
  if (hand.length !== 14 - 3 * meldCount) return false;
  const counts = countsOf(hand);
  if (meldCount === 0 && counts.filter(count => count === 2).length === 7) return true;
  for (let tile = 0; tile < 34; tile++) {
    if (counts[tile] < 2) continue;
    counts[tile] -= 2;
    if (allSets(counts)) return true;
    counts[tile] += 2;
  }
  return false;
}

const copies = (tile, count) => Array(count).fill(tile);
const sequence = start => [start, start + 1, start + 2];

function offersFor(hand, meldCount, seat, discard, wallLeft) {
  const { tile, seat: source } = discard;
  const counts = countsOf(hand);
  const offers = [];
  if (isWinning([...hand, tile], meldCount)) offers.push({ kind: 'hu' });
  if (counts[tile] >= 2) offers.push({ kind: 'peng' });
  if (wallLeft && counts[tile] === 3) offers.push({ kind: 'gangOpen' });
  if (distanceFrom(source, seat) === 1 && suited(tile)) {
    const rank = tile % 9;
    for (let offset = Math.max(-2, -rank); offset <= Math.min(0, 6 - rank); offset++) {
      const start = tile + offset;
      if (sequence(start).every(part => part === tile || counts[part])) offers.push({ kind: 'chi', start });
    }
  }
  if (offers.length) offers.push({ kind: 'pass' });
  return offers;
}

const ownedForClaim = (action, tile) => action.kind === 'chi'
  ? sequence(action.start).filter(part => part !== tile)
  : copies(tile, action.kind === 'peng' ? 2 : 3);

/** 牌墙与暗手只在牌局闭包内；每个观察者拿到自己的操作和公开桌面快照。 */
export function createMatch({ random = Math.random } = {}) {
  const wall = Array.from({ length: WALL_SIZE }, (_, index) => index >> 2);
  for (let index = wall.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [wall[index], wall[swap]] = [wall[swap], wall[index]];
  }
  const seats = SEATS.map(() => ({ hand: [], melds: [], river: [] }));
  for (let round = 0; round < 13; round++) for (const seat of seats) seat.hand.push(wall.pop());

  let phase = 'discard';
  let current = 0;
  let drawn = wall.pop();
  seats[current].hand.push(drawn);
  let last = null;
  let pending = null;
  let result = null;
  // 公开槽号取洗牌后的原位置，与槽内牌种无关；剩余槽始终是连续区间。
  let wallStart = 0;
  // 只保留本次生效的裁决顺序与公开位置；牌面仍由观察席快照过滤。
  let events = [{ kind: 'deal', seat: 0 }];

  const finish = outcome => {
    phase = 'end';
    result = outcome;
    pending = null;
    events.push(outcome.kind === 'win' ? { kind: 'hu', seat: outcome.winner } : { kind: 'exhaust' });
  };

  function draw(seat, supplement = false) {
    if (!wall.length) {
      finish({ kind: 'draw' });
      return;
    }
    current = seat;
    phase = 'discard';
    // 补张从牌墙另一端拿；任一端都消耗同一副 136 张牌。
    const slot = supplement ? wallStart++ : wallStart + wall.length - 1;
    drawn = supplement ? wall.shift() : wall.pop();
    seats[seat].hand.push(drawn);
    events.push({ kind: 'draw', seat, source: supplement ? 'supplement' : 'normal', slot });
  }

  function legalFor(seat) {
    if (phase === 'claim') return pending.offers[seat];
    if (phase !== 'discard' || seat !== current) return [];
    const { hand, melds } = seats[seat];
    const legal = [];
    if (drawn !== null) {
      if (isWinning(hand, melds.length)) legal.push({ kind: 'hu' });
      if (wall.length) {
        const counts = countsOf(hand);
        for (let tile = 0; tile < 34; tile++) {
          if (counts[tile] === 4) legal.push({ kind: 'gangClosed', tile });
        }
        for (const meld of melds) {
          if (meld.kind === 'peng' && counts[meld.tiles[0]]) {
            legal.push({ kind: 'gangAdded', tile: meld.tiles[0] });
          }
        }
      }
    }
    for (const tile of [...new Set(hand)].sort((a, b) => a - b)) legal.push({ kind: 'discard', tile });
    return legal;
  }

  function settleClaims() {
    const { replies } = pending;
    const discard = last;
    pending = null;
    const order = [1, 2, 3].map(offset => (discard.seat + offset) % 4);
    let winner = null;
    for (const seat of order) {
      const action = replies[seat];
      if (action && PRIORITY[action.kind] > (winner ? PRIORITY[winner.action.kind] : 0)) {
        winner = { seat, action };
      }
    }
    if (!winner) {
      draw(order[0]);
      return;
    }
    const { seat, action } = winner;
    if (action.kind === 'hu') {
      finish({ kind: 'win', winner: seat, from: discard.seat, tile: discard.tile });
      return;
    }
    const owned = ownedForClaim(action, discard.tile);
    removeTiles(seats[seat].hand, owned);
    seats[seat].melds.push({
      kind: action.kind,
      tiles: [...owned, discard.tile].sort((a, b) => a - b),
      source: discard.seat,
      taken: discard.tile,
    });
    seats[discard.seat].river.pop();
    last = null;
    events.push({ kind: action.kind, seat, meldIndex: seats[seat].melds.length - 1 });
    current = seat;
    phase = 'discard';
    if (action.kind === 'gangOpen') draw(seat, true);
  }

  function act(seat, intent) {
    if (!intent || !seats[seat]) return false;
    const action = legalFor(seat).find(choice => choice.kind === intent.kind &&
      choice.tile === intent.tile && choice.start === intent.start);
    if (!action) return false;
    events = [];
    if (phase === 'claim') {
      pending.replies[seat] = action;
      pending.offers[seat] = [];
      if (!pending.offers.some(offers => offers.length)) settleClaims();
      return true;
    }
    if (action.kind === 'hu') {
      finish({ kind: 'win', winner: seat, from: null, tile: drawn });
    } else if (action.kind === 'discard') {
      const river = seats[seat].river;
      removeTiles(seats[seat].hand, [action.tile]);
      last = { seat, tile: action.tile, index: river.length };
      river.push(action.tile);
      drawn = null;
      events.push({ kind: 'discard', seat, riverIndex: last.index });
      pending = {
        offers: seats.map((player, candidate) => candidate === seat ? []
          : offersFor(player.hand, player.melds.length, candidate, last, wall.length)),
        replies: [],
      };
      phase = 'claim';
      if (!pending.offers.some(offers => offers.length)) settleClaims();
    } else {
      const { hand, melds } = seats[seat];
      const tile = action.tile;
      let meldIndex;
      if (action.kind === 'gangClosed') {
        removeTiles(hand, copies(tile, 4));
        melds.push({ kind: action.kind, tiles: copies(tile, 4) });
        meldIndex = melds.length - 1;
      } else {
        removeTiles(hand, [tile]);
        meldIndex = melds.findIndex(entry => entry.kind === 'peng' && entry.tiles[0] === tile);
        const meld = melds[meldIndex];
        meld.kind = action.kind;
        meld.tiles.push(tile);
      }
      events.push({ kind: action.kind, seat, meldIndex });
      draw(seat, true);
    }
    return true;
  }

  function view(seat) {
    return {
      seat, phase, current, wallStart, wallLeft: wall.length, drawn: seat === current ? drawn : null,
      hand: seats[seat].hand.slice(),
      players: seats.map((player, index) => ({
        concealed: player.hand.length,
        river: player.river.slice(),
        melds: player.melds.map(meld => ({
          ...meld,
          tiles: meld.kind === 'gangClosed' && seat !== index ? copies(null, 4) : meld.tiles.slice(),
        })),
      })),
      last: last && { ...last },
      events: events.map(entry => ({ ...entry })),
      result: result && { ...result },
      legal: legalFor(seat).map(action => ({ ...action })),
    };
  }

  return { act, view };
}

const POWER = Array.from({ length: 9 }, (_, index) => 5 ** index);
const EMPTY_PROFILE = [0, -1, -1, -1, -1, -1, -1, -1, -1, -1];
const BUDGET_EXHAUSTED = Symbol('向听预算');
export const AI_BUDGET = Object.freeze({
  normal: Object.freeze({ shortlist: 3, profiles: 1_100 }),
  hard: Object.freeze({ shortlist: 5, profiles: 1_650 }),
});

// 每个槽是固定「将牌 0/1、面子 0～4」下所能保留的最多搭子数。
function improveProfile(target, source, eyes, sets, shapes) {
  const shift = eyes * 5 + sets;
  for (let head = 0; head <= 1 - eyes; head++) {
    for (let set = 0; set <= 4 - sets; set++) {
      const index = head * 5 + set;
      if (source[index] >= 0) target[index + shift] = Math.max(target[index + shift], source[index] + shapes);
    }
  }
}

function joinProfiles(left, right) {
  const joined = Array(10).fill(-1);
  for (let index = 0; index < left.length; index++) {
    if (left[index] >= 0) improveProfile(joined, right, index >= 5, index % 5, left[index]);
  }
  return joined;
}

function createDistanceSolver(profileBudget) {
  const suits = new Map([[0, EMPTY_PROFILE]]);
  const honors = new Map([[0, EMPTY_PROFILE]]);

  function profile(code, cache, numbered) {
    const memo = cache.get(code);
    if (memo) return memo;
    if (profileBudget-- === 0) throw BUDGET_EXHAUSTED;
    let first = 0;
    while (Math.floor(code / POWER[first]) % 5 === 0) first++;
    const unit = POWER[first];
    const remaining = code - unit;
    const copiesHere = Math.floor(code / unit) % 5;
    const best = profile(remaining, cache, numbered).slice();
    if (copiesHere >= 2) {
      const pair = profile(remaining - unit, cache, numbered);
      improveProfile(best, pair, 0, 0, 1);
      improveProfile(best, pair, 1, 0, 0);
      if (copiesHere >= 3) improveProfile(best, profile(remaining - 2 * unit, cache, numbered), 0, 1, 0);
    }
    if (numbered && first < 8) {
      const next = POWER[first + 1];
      const near = Math.floor(code / next) % 5;
      const far = first < 7 && Math.floor(code / POWER[first + 2]) % 5;
      if (near) improveProfile(best, profile(remaining - next, cache, numbered), 0, 0, 1);
      if (far) {
        improveProfile(best, profile(remaining - POWER[first + 2], cache, numbered), 0, 0, 1);
        if (near) {
          improveProfile(best, profile(remaining - next - POWER[first + 2], cache, numbered), 0, 1, 0);
        }
      }
    }
    cache.set(code, best);
    return best;
  }

  return (counts, fixed) => {
    let pairs = 0;
    let distinct = 0;
    let total = EMPTY_PROFILE;
    for (let start = 0; start < 34; start += 9) {
      let code = 0;
      for (let tile = start; tile < Math.min(start + 9, 34); tile++) {
        const count = counts[tile];
        if (count >= 2) pairs++;
        if (count) distinct++;
        code += count * POWER[tile - start];
      }
      if (code) {
        const block = start === 27 ? profile(code, honors, false) : profile(code, suits, true);
        total = total === EMPTY_PROFILE ? block : joinProfiles(total, block);
      }
    }
    let best = fixed ? 8 : 6 - pairs + Math.max(0, 7 - distinct);
    for (let index = 0; index < total.length; index++) {
      const sets = fixed + index % 5;
      if (total[index] < 0 || sets > 4) continue;
      best = Math.min(best, 8 - 2 * sets - Math.min(total[index], 4 - sets) - (index >= 5));
    }
    return best;
  };
}

function shapeValue(counts, fixed) {
  let score = fixed * 10;
  for (let tile = 0; tile < 34; tile++) {
    if (!counts[tile]) continue;
    const count = counts[tile];
    score += count === 2 ? 4 : count >= 3 ? 9 : 0;
    if (!suited(tile)) continue;
    const rank = tile % 9;
    if (rank < 8 && counts[tile + 1]) score += 2;
    if (rank < 7 && counts[tile + 2]) score += counts[tile + 1] ? 3 : 1;
    if (rank > 0 && rank < 8) score += 0.12;
  }
  return score;
}

function unseenTiles(view, counts) {
  const remaining = Uint8Array.from(counts, count => 4 - count);
  for (const player of view.players) {
    for (const tile of player.river) remaining[tile]--;
    for (const meld of player.melds) {
      for (const tile of meld.tiles) if (tile !== null) remaining[tile]--;
    }
  }
  return remaining;
}

function publicDanger(view, tile, unseen) {
  let links = 0;
  if (suited(tile)) {
    const rank = tile % 9;
    for (let offset = Math.max(-2, -rank); offset <= Math.min(0, 6 - rank); offset++) {
      if (sequence(tile + offset).every(part => part === tile || unseen[part])) links++;
    }
  }
  let pressure = 0;
  for (const [seat, player] of view.players.entries()) {
    if (seat === view.seat) continue;
    const open = player.melds.filter(meld => meld.kind !== 'gangClosed').length;
    // 基础玩法没有振听；对方曾打过该牌只降低风险，不视为绝对安全。
    const discardHint = player.river.includes(tile) ? 0.28 : 1;
    pressure += (0.55 + open * 0.47 + Math.min(10, player.river.length) * 0.07) * discardHint;
  }
  return (unseen[tile] * 0.62 + links * 0.66) * pressure * (1 + (83 - view.wallLeft) / 95);
}

function candidatePositions(view, counts, danger) {
  const positions = [];
  const fixed = view.players[view.seat].melds.length;
  for (const action of view.legal) {
    const add = (tiles, meldCount, discarding = null, commitment = 0, bonus = 0) => {
      const projection = counts.slice();
      for (const tile of tiles) projection[tile]--;
      if (discarding !== null) projection[discarding]--;
      positions.push({
        action, counts: projection, fixed: meldCount, commitment, bonus,
        shape: shapeValue(projection, meldCount),
        danger: discarding === null ? 0 : danger(discarding),
      });
    };
    switch (action.kind) {
      case 'discard': add([], fixed, action.tile); break;
      case 'pass': add([], fixed); break;
      case 'gangClosed': add(copies(action.tile, 4), fixed + 1, null, 0, 1.8); break;
      case 'gangAdded': add([action.tile], fixed, null, 0, 1.8); break;
      case 'gangOpen': add(ownedForClaim(action, view.last.tile), fixed + 1, null, 1, 1.8); break;
      case 'chi':
      case 'peng': {
        const used = ownedForClaim(action, view.last.tile);
        const left = counts.slice();
        for (const tile of used) left[tile]--;
        // 副露后还要切一张；用切牌后的同等手牌长度与「过」比较。
        for (let tile = 0; tile < 34; tile++) if (left[tile]) add(used, fixed + 1, tile, 2);
        break;
      }
    }
  }
  return positions;
}

/**
 * 唯一输入是席位快照。简单保留形搭；普通看向听与有效进张；困难再按公开危险修正。
 * 确定性限额耗尽时改用已完整算出的同层评分，不比较半套进张结果。
 */
export function chooseAiAction(view, difficulty = 'normal') {
  if (view.legal.length <= 1) return view.legal[0] ?? null;
  const win = view.legal.find(action => action.kind === 'hu');
  if (win) return win;
  const counts = countsOf(view.hand);
  const budget = AI_BUDGET[difficulty];
  const unseen = budget && unseenTiles(view, counts);
  const risks = new Map();
  const positions = candidatePositions(view, counts, tile => {
    if (difficulty !== 'hard') return 0;
    if (!risks.has(tile)) risks.set(tile, publicDanger(view, tile, unseen));
    return risks.get(tile);
  });
  const cheap = position => position.shape - position.commitment + position.bonus - position.danger;
  const base = positions.slice().sort((left, right) => cheap(right) - cheap(left));
  if (!budget) return base[0].action;

  const solve = createDistanceSolver(budget.profiles);
  const tiebreak = position => position.shape * 0.16 - position.commitment + position.bonus - position.danger;
  let ranked = base;
  try {
    for (const position of positions) position.distance = solve(position.counts, position.fixed);
    ranked = positions.slice().sort((left, right) => left.distance - right.distance || tiebreak(right) - tiebreak(left));
    const best = ranked[0].distance;
    const shortlist = ranked.filter(position => position.distance === best).slice(0, budget.shortlist);
    const pass = ranked.find(position => position.action.kind === 'pass' && position.distance === best);
    if (pass && !shortlist.includes(pass)) shortlist[shortlist.length - 1] = pass;
    let chosen = shortlist[0];
    let high = -Infinity;
    for (const position of shortlist) {
      let live = 0;
      for (let tile = 0; tile < 34; tile++) {
        if (!unseen[tile]) continue;
        position.counts[tile]++;
        const improved = solve(position.counts, position.fixed) < position.distance;
        position.counts[tile]--;
        if (improved) live += unseen[tile];
      }
      const score = live + tiebreak(position);
      if (score > high) {
        chosen = position;
        high = score;
      }
    }
    return chosen.action;
  } catch (error) {
    if (error !== BUDGET_EXHAUSTED) throw error;
    return ranked[0].action;
  }
}
