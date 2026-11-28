import assert from 'node:assert/strict';
import test from 'node:test';
import { BLACK, HARD_LIMITS, SIZE, WHITE, chooseMove, createGame, playMove } from './engine.mjs';

const at = (row, col) => row * SIZE + col;
const point = (state, coordinate) => playMove(state, at(...coordinate));

function position(black, white) {
  const state = createGame();
  assert.ok(black.length === white.length || black.length === white.length + 1);
  for (let i = 0; i < black.length; i++) {
    assert.ok(point(state, black[i]), `黑方第 ${i + 1} 手不合法`);
    if (i < white.length) assert.ok(point(state, white[i]), `白方第 ${i + 1} 手不合法`);
  }
  return state;
}

const spaced = [[0, 0], [0, 4], [0, 8], [0, 12], [4, 0], [4, 4]];
const gappedFour = [[7, 4], [7, 5], [7, 7], [7, 8]];

test('十五路黑先，越界和重复落子均不换手；开新局不保留棋子', () => {
  const state = createGame();
  assert.equal(SIZE, 15);
  assert.equal(state.board.length, 225);
  assert.equal(state.turn, BLACK);
  for (const index of [-1, 225, 1.5]) assert.equal(playMove(state, index), false);
  assert.equal(state.moves, 0);
  assert.ok(point(state, [14, 14]));
  assert.equal(state.board[224], BLACK);
  assert.equal(state.turn, WHITE);
  assert.equal(point(state, [14, 14]), false);
  assert.equal(state.turn, WHITE);
  assert.equal(state.moves, 1);
  assert.equal(createGame().board[224], 0);
});

test('中间补子一手连六，胜线包含六子且终局禁止再走', () => {
  const black = [[7, 3], [7, 4], [7, 5], [7, 7], [7, 8]];
  const state = position(black, spaced.slice(0, 5));
  assert.ok(point(state, [7, 6]));
  assert.equal(state.winner, BLACK);
  assert.equal(state.draw, false);
  assert.deepEqual(new Set(state.winningLine), new Set([...black, [7, 6]].map(([r, c]) => at(r, c))));
  assert.equal(point(state, [14, 14]), false);
  assert.equal(chooseMove(state, 'hard').index, -1);
});

test('白方在边界反斜线连五可胜，单维索引跨行不成线', () => {
  const noLine = position([[0, 14], [1, 0], [1, 1], [1, 2], [1, 3]], [[4, 0], [4, 4], [4, 8], [4, 12]]);
  assert.equal(noLine.winner, 0);
  const diagonal = [[0, 4], [1, 3], [2, 2], [3, 1], [4, 0]];
  const state = position([[14, 0], [14, 4], [14, 8], [14, 12], [10, 10]], diagonal);
  assert.equal(state.winner, WHITE);
  assert.deepEqual(new Set(state.winningLine), new Set(diagonal.map(([r, c]) => at(r, c))));
});

test('交错双列可以走足 225 手且只判和棋', () => {
  const black = [], white = [];
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      ((row + Math.floor(col / 2)) % 2 ? white : black).push([row, col]);
    }
  }
  const state = position(black, white);
  assert.equal(state.moves, 225);
  assert.equal(state.draw, true);
  assert.equal(state.winner, 0);
  assert.deepEqual(state.winningLine, []);
  assert.equal(chooseMove(state, 'normal').index, -1);
});

test('简单会接自己的棋；普通和困难会封堵跳四', () => {
  const state = position(gappedFour, spaced.slice(0, 3));
  const easy = chooseMove(state, 'easy').index;
  assert.equal(state.board[easy], 0);
  assert.ok([3, 5, 7, 9].includes(easy), '简单档在白方已有棋子的旁边连子');
  assert.equal(chooseMove(state, 'normal').index, at(7, 6));
  assert.equal(chooseMove(state, 'hard').index, at(7, 6));
});

test('双方都有立即胜点时，补自己的跳四先赢', () => {
  const state = position(gappedFour, [[0, 0], [0, 1], [0, 2], [0, 3]]);
  for (const mode of ['easy', 'normal', 'hard']) {
    assert.equal(chooseMove(state, mode).index, at(7, 6));
  }
});

test('困难会下合法双四：两条线各仅一个胜点，挡任意一个都挡不住另一边', () => {
  const black = [[7, 4], [7, 5], [7, 6], [4, 7], [5, 7], [6, 7]];
  const white = [[7, 3], [3, 7], ...spaced.slice(0, 4)];
  for (const [block, finish] of [[[7, 8], [8, 7]], [[8, 7], [7, 8]]]) {
    const state = position(black, white);
    assert.equal(chooseMove(state, 'hard').index, at(7, 7));
    assert.ok(point(state, [7, 7]));
    assert.equal(state.winner, 0);
    assert.ok(point(state, block));
    assert.equal(chooseMove(state, 'hard').index, at(...finish));
    assert.ok(point(state, finish));
    assert.equal(state.winner, BLACK);
  }
});

test('困难封住对手活三的两种成双威胁走法，而非只在别处连子', () => {
  const state = position([[7, 6], [7, 7], [7, 8]], spaced.slice(0, 2));
  const decision = chooseMove(state, 'hard');
  assert.ok([at(7, 5), at(7, 9)].includes(decision.index));
  assert.equal(decision.rootCandidates, 2);
});

test('重合五格窗给出同一个胜点，不误判为已有两个胜点', () => {
  const state = position([[7, 4], [7, 7], [7, 8], [7, 9]], [[7, 3], [7, 10], [0, 0], [0, 4]]);
  assert.ok(chooseMove(state, 'hard').nodes > 1);
});

test('困难的双层前瞻改变贪心选点，候选和节点可计量且不改棋局', () => {
  const state = position([[7, 7], [8, 7], [7, 5], [9, 8]], [[8, 8], [7, 8], [6, 7], [10, 9]]);
  const before = structuredClone(state);
  assert.equal(chooseMove(state, 'normal').index, at(8, 9));
  const decision = chooseMove(state, 'hard');
  assert.equal(decision.index, at(7, 6));
  assert.equal(state.board[decision.index], 0);
  assert.ok(decision.nodes > 1 + decision.rootCandidates, '至少评估一个对手应手');
  assert.ok(decision.rootCandidates <= HARD_LIMITS.rootCandidates);
  assert.ok(decision.replyCandidates <= HARD_LIMITS.replyCandidates);
  assert.ok(decision.nodes <= HARD_LIMITS.nodes);
  assert.deepEqual(chooseMove(state, 'hard'), decision);
  assert.deepEqual(state, before);
});
