export const SIZE = 15;
export const BLACK = 1;
export const WHITE = 2;
const EMPTY = 0;
const CAPACITY = SIZE ** 2;
const MIDDLE = (SIZE - 1) / 2;
const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const WEIGHT = [0, 6, 28, 130, 650];
const MATE = 1_000_000;

const rootCandidates = 8, replyCandidates = 4;
export const HARD_LIMITS = Object.freeze({
  depth: 2,
  rootCandidates,
  replyCandidates,
  nodes: 1 + rootCandidates * (1 + replyCandidates),
});

const inside = (row, col) => row >= 0 && row < SIZE && col >= 0 && col < SIZE;
const opponent = side => BLACK + WHITE - side;
const centerWeight = Array.from({ length: CAPACITY }, (_, index) =>
  SIZE - Math.abs(Math.floor(index / SIZE) - MIDDLE) - Math.abs(index % SIZE - MIDDLE));

// 把所有五格窗预编为固定坐标；长连必然覆盖至少一个窗口，边界不会串行。
const windows = [];
for (let row = 0; row < SIZE; row++) {
  for (let col = 0; col < SIZE; col++) {
    for (const [dr, dc] of DIRECTIONS) {
      if (inside(row + dr * 4, col + dc * 4)) {
        windows.push(Array.from({ length: 5 }, (_, step) => (row + dr * step) * SIZE + col + dc * step));
      }
    }
  }
}

export function createGame() {
  return {
    board: new Uint8Array(CAPACITY),
    turn: BLACK,
    moves: 0,
    lastMove: -1,
    winner: EMPTY,
    winningLine: [],
    draw: false,
  };
}

function winningLine(board, index, side) {
  const row = Math.floor(index / SIZE), col = index % SIZE;
  const joined = [];
  for (const [dr, dc] of DIRECTIONS) {
    const line = [index];
    for (const sign of [-1, 1]) {
      for (let r = row + dr * sign, c = col + dc * sign; inside(r, c); r += dr * sign, c += dc * sign) {
        const next = r * SIZE + c;
        if (board[next] !== side) break;
        line.push(next);
      }
    }
    if (line.length >= 5) joined.push(...line.slice(1));
  }
  return joined.length ? [index, ...joined] : [];
}

export function playMove(state, index) {
  if (!Number.isInteger(index) || index < 0 || index >= CAPACITY ||
      state.winner || state.draw || state.board[index] !== EMPTY) return false;

  const side = state.turn;
  state.board[index] = side;
  state.lastMove = index;
  state.moves++;
  state.winningLine = winningLine(state.board, index, side);
  if (state.winningLine.length) state.winner = side;
  else if (state.moves === CAPACITY) state.draw = true;
  else state.turn = opponent(side);
  return true;
}

function newProfile() {
  return {
    values: new Int32Array(CAPACITY),
    winMask: new Uint8Array(CAPACITY),
    wins: [],
    followups: new Array(CAPACITY),
    forks: [],
    pressure: 0,
  };
}

function addFollowup(profile, move, target) {
  let targets = profile.followups[move];
  if (!targets) {
    profile.followups[move] = [target];
  } else if (!targets.includes(target)) {
    targets.push(target);
    if (targets.length === 2) profile.forks.push(move);
  }
}

function inspect(board) {
  const profiles = [null, newProfile(), newProfile()];
  for (const window of windows) {
    let side = EMPTY, count = 0, first = -1, second = -1;
    for (const index of window) {
      const stone = board[index];
      if (stone === EMPTY) {
        second = first;
        first = index;
      } else {
        if (side && side !== stone) {
          side = EMPTY;
          break;
        }
        side = stone;
        count++;
      }
    }
    if (!side || count === 5) continue;

    const profile = profiles[side];
    profile.pressure += WEIGHT[count];
    for (const index of window) {
      if (board[index] === EMPTY) profile.values[index] += WEIGHT[count];
    }
    if (count === 4 && profile.winMask[first] === 0) {
      profile.winMask[first] = 1;
      profile.wins.push(first);
    } else if (count === 3) {
      // 三子两空：落在其中一空后，另一空就是即时胜点。重叠窗口不能重复计数。
      addFollowup(profile, first, second);
      addFollowup(profile, second, first);
    }
  }
  return profiles;
}

function rank(moves, own, enemy, defend) {
  const value = index => own.values[index] * 10 + (defend ? enemy.values[index] * 9 : 0) + centerWeight[index];
  return moves.sort((a, b) => value(b) - value(a) || a - b);
}

function emptyPoints(board) {
  const moves = [];
  for (let i = 0; i < CAPACITY; i++) {
    if (board[i] === EMPTY) moves.push(i);
  }
  return moves;
}

function neutralizesForks(move, own, enemy) {
  const counter = own.followups[move]?.[0];
  return enemy.forks.every(fork => {
    if (move === fork || (counter !== undefined && counter !== fork)) return true;
    // 异处落子至多占去一个胜点。反先仅在该叉点本身不是我方胜点时成立。
    const targets = enemy.followups[fork];
    return targets.length === 2 && targets.includes(move);
  });
}

// 两层着法内做带剪枝的极大极小；每个节点先全盘识别战术，不让候选截断漏掉必走点。
function search(board, side, depth, alpha, beta, ply, stats) {
  stats.nodes++;
  const moves = emptyPoints(board);
  if (!moves.length) return { index: -1, score: 0 };
  const profiles = inspect(board);
  const own = profiles[side], enemy = profiles[opponent(side)];
  const bestOf = points => rank(points, own, enemy, true)[0];

  if (own.wins.length) return { index: bestOf(own.wins), score: MATE - ply - 1 };
  if (enemy.wins.length > 1) return { index: bestOf(enemy.wins), score: -MATE + ply + 2 };
  if (ply === 0 && enemy.wins.length === 1) return { index: enemy.wins[0], score: 0 };

  let choices = moves;
  if (enemy.wins.length) {
    choices = enemy.wins;
  } else {
    if (own.forks.length) return { index: bestOf(own.forks), score: MATE - ply - 3 };
    if (enemy.forks.length) {
      choices = moves.filter(move => neutralizesForks(move, own, enemy));
      if (!choices.length) return { index: bestOf(moves), score: -MATE + ply + 4 };
    }
  }

  if (depth === 0) {
    return { index: -1, score: own.pressure - enemy.pressure - (enemy.wins.length ? 2_400 : 0) };
  }
  rank(choices, own, enemy, true);
  const count = Math.min(choices.length, ply === 0 ? HARD_LIMITS.rootCandidates : HARD_LIMITS.replyCandidates);
  stats[ply === 0 ? 'rootCandidates' : 'replyCandidates'] =
    Math.max(stats[ply === 0 ? 'rootCandidates' : 'replyCandidates'], count);
  let index = choices[0], best = -Infinity;
  for (let i = 0; i < count; i++) {
    const move = choices[i];
    board[move] = side;
    const score = -search(board, opponent(side), depth - 1, -beta, -alpha, ply + 1, stats).score;
    board[move] = EMPTY;
    if (score > best) {
      best = score;
      index = move;
    }
    alpha = Math.max(alpha, score);
    if (alpha >= beta) break;
  }
  return { index, score: best };
}

// 决策与统计都是确定性的，搜索只在副本中试走。
export function chooseMove(state, mode) {
  const stats = { index: -1, nodes: 0, rootCandidates: 0, replyCandidates: 0 };
  if (state.winner || state.draw) return stats;
  if (state.moves === 0) {
    stats.index = MIDDLE * SIZE + MIDDLE;
  } else if (mode === 'hard') {
    stats.index = search(state.board.slice(), state.turn, HARD_LIMITS.depth, -Infinity, Infinity, 0, stats).index;
  } else {
    const profiles = inspect(state.board);
    const own = profiles[state.turn], enemy = profiles[opponent(state.turn)];
    const defend = mode !== 'easy';
    const choices = own.wins.length ? own.wins : (defend && enemy.wins.length ? enemy.wins : emptyPoints(state.board));
    stats.index = rank(choices, own, enemy, defend)[0];
  }
  return stats;
}
