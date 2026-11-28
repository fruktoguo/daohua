export const SEAT_COUNT = 4;
export const PIECE_COUNT = 4;
export const HANGAR = -2;
export const LAUNCH = -1;
export const RING_LENGTH = 52;
export const HOME_LENGTH = 6;
export const FINISH = RING_LENGTH + HOME_LENGTH - 1;
export const FLIGHT_FROM = 20;
export const FLIGHT_TO = FLIGHT_FROM + 12;
const HOP_LENGTH = 4;
const DIE_SIDES = 6;

/** 棋子的进度从本色起飞位算起；同一共享格只用全局环线索引判断。 */
export function trackIndex(seat, position) {
  return (seat * (RING_LENGTH / SEAT_COUNT) + position) % RING_LENGTH;
}

function isTrack(position) {
  return position >= 0 && position < RING_LENGTH;
}

export function createState() {
  return {
    turn: 0,
    phase: 'roll',
    die: null,
    pieces: Array.from({ length: SEAT_COUNT }, () => Array(PIECE_COUNT).fill(HANGAR)),
    winner: null,
  };
}

function advanceTurn(state) {
  return { ...state, turn: (state.turn + 1) % SEAT_COUNT, phase: 'roll' };
}

/** 每次实际掷骰只取一个随机值；无可走棋时交给下一位。 */
export function rollDice(state, random = Math.random) {
  if (state.phase !== 'roll') throw new RangeError('当前不能掷骰');
  const sample = random();
  if (!(sample >= 0 && sample < 1)) throw new RangeError('随机值须在 [0, 1) 内');
  const die = 1 + Math.floor(sample * DIE_SIDES);
  const next = { ...state, die, phase: 'move' };
  return state.pieces[state.turn].some((position) => canMove(position, die)) ? next : advanceTurn(next);
}

function canMove(position, die) {
  return position !== FINISH && (position !== HANGAR || die === DIE_SIDES);
}

/** 按真实行棋次序列出路径，供界面和撞机预判共用。 */
function route(from, die) {
  if (from === HANGAR) return [{ position: LAUNCH, kind: 'launch' }];

  // 越过终点时从终点数回超出的每一步，不将路过终点记为归巢。
  const steps = Array.from({ length: die }, (_, step) => ({
    position: FINISH - Math.abs(FINISH - (from + step + 1)),
    kind: 'step',
  }));
  let to = steps.at(-1).position;
  if (to !== FLIGHT_FROM && isTrack(to) && to % HOP_LENGTH === 0 && to + HOP_LENGTH < RING_LENGTH) {
    to += HOP_LENGTH;
    steps.push({ position: to, kind: 'hop' });
  }
  if (to === FLIGHT_FROM) steps.push({ position: FLIGHT_TO, kind: 'flight' });
  return steps;
}

/** 只撞最终落点的敌机；同色可以同格，不形成路障或联合移动。 */
export function legalMoves(state) {
  if (state.phase !== 'move') return [];
  const { turn, die, pieces } = state;
  return pieces[turn].flatMap((from, piece) => {
    if (!canMove(from, die)) return [];
    const steps = route(from, die);
    const to = steps.at(-1).position;
    const captures = [];
    if (isTrack(to)) {
      const target = trackIndex(turn, to);
      pieces.forEach((fleet, seat) => {
        if (seat === turn) return;
        fleet.forEach((position, otherPiece) => {
          if (isTrack(position) && trackIndex(seat, position) === target) {
            captures.push({ seat, piece: otherPiece });
          }
        });
      });
    }
    return [{ piece, from, to, steps, captures }];
  });
}

function applyPositions(pieces, turn, move) {
  const nextPieces = pieces.map((fleet) => fleet.slice());
  nextPieces[turn][move.piece] = move.to;
  for (const { seat, piece } of move.captures) nextPieces[seat][piece] = HANGAR;
  return nextPieces;
}

export function playMove(state, piece) {
  const move = legalMoves(state).find((candidate) => candidate.piece === piece);
  if (!move) throw new RangeError('这架飞机不能走');
  const pieces = applyPositions(state.pieces, state.turn, move);
  const next = { ...state, pieces, phase: 'roll' };
  if (pieces[state.turn].every((position) => position === FINISH)) {
    return { move, state: { ...next, phase: 'finished', winner: state.turn } };
  }
  return { move, state: state.die === DIE_SIDES ? next : advanceTurn(next) };
}

function immediateValue(state, move) {
  const capturedValue = move.captures.reduce((sum, { seat, piece }) => (
    sum + 8 + state.pieces[seat][piece] * 0.27
  ), 0);
  if (move.to === FINISH) return 64;
  if (move.from === HANGAR) return 10;
  const entersHome = move.from < RING_LENGTH && move.to >= RING_LENGTH;
  return move.to - move.from + (entersHome ? 8 : 0) + capturedValue;
}

function landingRisk(state, move) {
  if (!isTrack(move.to)) return 0;
  const target = trackIndex(state.turn, move.to);
  const pieces = applyPositions(state.pieces, state.turn, move);
  let survives = 1;
  for (let seat = 0; seat < SEAT_COUNT; seat++) {
    if (seat === state.turn) continue;
    let dangerFaces = 0;
    for (let die = 1; die <= DIE_SIDES; die++) {
      if (pieces[seat].some((from) => {
        if (!canMove(from, die)) return false;
        const to = route(from, die).at(-1).position;
        return isTrack(to) && trackIndex(seat, to) === target;
      })) dangerFaces++;
    }
    survives *= 1 - dangerFaces / DIE_SIDES;
  }
  const exposedValue = pieces[state.turn].reduce((sum, pos) => sum + (pos === move.to ? 8 + pos * 0.70 : 0), 0);
  // 六点仍轮到自己，之后才会暴露给对手；不把各家第一掷的风险当作确定撞机。
  return (1 - survives) * exposedValue * (state.die === DIE_SIDES ? 0.55 : 1);
}

/** 简单均匀挑选合法棋；普通看即时收益；困难在此之外估算各家下一掷的公开风险。 */
export function chooseMove(state, mode, random = Math.random) {
  const moves = legalMoves(state);
  if (!moves.length) return null;
  if (moves.length === 1) return moves[0].piece;
  if (mode === 'easy') return moves[Math.floor(random() * moves.length)].piece;

  // 最坏只预演四候选 × 三对手 × 六种点数 × 四架飞机，不消耗骰子随机源。
  let best = moves[0];
  let bestValue = -Infinity;
  for (const move of moves) {
    const value = immediateValue(state, move) - (mode === 'hard' ? landingRisk(state, move) : 0);
    if (value > bestValue) {
      best = move;
      bestValue = value;
    }
  }
  return best.piece;
}
