import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SEAT_COUNT, PIECE_COUNT, HANGAR, LAUNCH, RING_LENGTH, HOME_LENGTH, FINISH,
  FLIGHT_FROM, FLIGHT_TO, createState, trackIndex, rollDice, legalMoves, playMove, chooseMove,
} from './engine.mjs';

const face = (die) => () => (die - 0.5) / 6;

function ready(die, fleets, turn = 0) {
  const state = createState();
  state.turn = turn;
  for (const [seat, positions] of Object.entries(fleets)) {
    positions.forEach((position, piece) => { state.pieces[seat][piece] = position; });
  }
  return rollDice(state, face(die));
}

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

test('四方等距、各四子；非六无棋即过，六点用来起飞并连掷', () => {
  const fresh = createState();
  assert.equal(fresh.pieces.length, 4);
  assert.deepEqual(fresh.pieces, Array.from({ length: 4 }, () => Array(4).fill(HANGAR)));
  assert.deepEqual(Array.from({ length: SEAT_COUNT }, (_, seat) => trackIndex(seat, 0)), [0, 13, 26, 39]);
  assert.equal(trackIndex(3, 13), 0);

  const pass = rollDice(fresh, face(3));
  assert.deepEqual([pass.turn, pass.phase, pass.die], [1, 'roll', 3]);
  assert.deepEqual(legalMoves(pass), []);
  let draws = 0;
  const takeoff = rollDice(pass, () => { draws++; return face(6)(); });
  assert.equal(draws, 1);
  assert.deepEqual(legalMoves(takeoff).map(({ to }) => to), [LAUNCH, LAUNCH, LAUNCH, LAUNCH]);
  assert.throws(() => rollDice(takeoff, face(6)), RangeError);
  assert.throws(() => playMove(takeoff, 4), RangeError);
  const { state: bonus } = playMove(takeoff, 2);
  assert.equal(pass.pieces[1][2], HANGAR);
  assert.deepEqual([bonus.pieces[1][2], bonus.turn, bonus.phase], [LAUNCH, 1, 'roll']);

  const next = rollDice(bonus, face(6));
  assert.equal(legalMoves(next)[2].to, 5);
  const sameSeat = playMove(next, 2).state;
  const thirdSix = playMove(rollDice(sameSeat, face(6)), 0).state;
  assert.deepEqual([thirdSix.turn, thirdSix.pieces[1][0]], [1, LAUNCH]);
});

test('落同色只跳一次；可跳入航线或直接飞，近归巢不越界跳', () => {
  for (let seat = 0; seat < SEAT_COUNT; seat++) {
    const fleets = (progress) => ({ [seat]: [progress] });
    const hop = legalMoves(ready(1, fleets(3), seat))[0];
    assert.deepEqual(hop.steps, [{ position: 4, kind: 'step' }, { position: 8, kind: 'hop' }]);
    const chain = legalMoves(ready(1, fleets(FLIGHT_FROM - 5), seat))[0];
    assert.deepEqual(chain.steps.map(({ position, kind }) => [position, kind]), [
      [FLIGHT_FROM - 4, 'step'], [FLIGHT_FROM, 'hop'], [FLIGHT_TO, 'flight'],
    ]);
    const direct = legalMoves(ready(1, fleets(FLIGHT_FROM - 1), seat))[0];
    assert.deepEqual(direct.steps, [{ position: FLIGHT_FROM, kind: 'step' }, { position: FLIGHT_TO, kind: 'flight' }]);
    assert.equal(legalMoves(ready(1, fleets(46), seat))[0].to, 47);
    assert.equal(legalMoves(ready(1, fleets(47), seat))[0].to, 48);
  }
});

test('撞回最终落点的全部敌机，不撞途中格、友机或专属航道', () => {
  const state = ready(1, { 0: [15], 1: [19, 19, RING_LENGTH + 2], 2: [42], 3: [33] });
  const result = playMove(state, 0);
  assert.deepEqual(result.move.captures, [{ seat: 1, piece: 0 }, { seat: 1, piece: 1 }]);
  assert.equal(result.state.pieces[0][0], 32);
  assert.deepEqual(result.state.pieces[1].slice(0, 3), [HANGAR, HANGAR, RING_LENGTH + 2]);
  assert.equal(result.state.pieces[2][0], 42); // 骰点落格 16，不是最终落点。
  assert.equal(result.state.pieces[3][0], 33); // 跳格落点 20，不是最终落点。
  assert.equal(state.pieces[1][0], 19);
  const stack = playMove(ready(1, { 0: [15, 32] }), 0);
  assert.deepEqual(stack.state.pieces[0].slice(0, 2), [32, 32]);
  assert.deepEqual(stack.move.captures, []);
});

test('完整六格归巢航道；折返未归巢，六点精确进第四子立即获胜', () => {
  const entry = playMove(ready(2, { 0: [RING_LENGTH - 2] }), 0);
  assert.deepEqual(entry.move.steps.map(({ position }) => position), [RING_LENGTH - 1, RING_LENGTH]);
  assert.equal(FINISH - RING_LENGTH + 1, HOME_LENGTH);

  const fleets = { 0: [FINISH - 2, FINISH, FINISH, FINISH] };
  const bounce = playMove(ready(5, fleets), 0);
  assert.deepEqual(bounce.move.steps.map(({ position }) => position), [FINISH - 1, FINISH, FINISH - 1, FINISH - 2, FINISH - 3]);
  assert.equal(bounce.state.winner, null);
  assert.deepEqual([bounce.state.turn, bounce.state.phase], [1, 'roll']);
  assert.equal(legalMoves(ready(2, fleets)).length, 1);
  const { state: won } = playMove(ready(6, { 3: [FINISH - 6, FINISH, FINISH, FINISH] }, 3), 0);
  assert.deepEqual(won.pieces[3], Array(PIECE_COUNT).fill(FINISH));
  assert.deepEqual([won.winner, won.phase, won.turn], [3, 'finished', 3]);
  assert.throws(() => rollDice(won, face(6)), RangeError);
});

test('三档在相同公开局势做出三种合法选择，困难档不借用随机值', () => {
  const state = ready(1, { 0: [43, 11, 29], 1: [34] });
  assert.deepEqual(legalMoves(state).map(({ piece, to }) => [piece, to]), [[0, 48], [1, 16], [2, 30]]);
  const unavailable = () => assert.fail('普通或困难档读取了随机源');
  assert.equal(chooseMove(state, 'easy', () => 0.99), 2);
  assert.equal(chooseMove(state, 'normal', unavailable), 0);
  assert.equal(chooseMove(state, 'hard', unavailable), 1);
  assert.equal(chooseMove(ready(1, { 0: [43, 11, 29] }), 'hard', unavailable), 0);
});

function runMatch(seed) {
  let state = createState();
  const dice = seeded(seed);
  const choice = seeded(seed ^ 0x12345678);
  const modes = ['normal', 'easy', 'hard', 'normal'];
  const transcript = [];
  let draws = 0;
  for (let roll = 0; roll < 1000 && state.winner === null; roll++) {
    const seat = state.turn;
    state = rollDice(state, () => { draws++; return dice(); });
    const piece = chooseMove(state, modes[seat], choice);
    transcript.push([seat, state.die, piece]);
    if (state.phase === 'move') {
      assert.ok(legalMoves(state).some((move) => move.piece === piece));
      state = playMove(state, piece).state;
    } else {
      assert.equal(piece, null);
    }
  }
  assert.notEqual(state.winner, null, `固定种子 ${seed} 未收局`);
  assert.equal(state.pieces[state.winner].filter((position) => position === FINISH).length, PIECE_COUNT);
  assert.equal(draws, transcript.length);
  return { state, transcript };
}

test('固定种子分别重放完整四人局，骰点消耗、选棋与结局均一致', () => {
  for (const seed of [7, 42, 20261128]) assert.deepEqual(runMatch(seed), runMatch(seed));
});
