import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAction, BOARD, createGame } from './engine.mjs';
import { settlementCue } from './event-scene.mjs';

const nameOf = seat => ['你', '青玄', '云岚', '玄烨'][seat];

test('租金回执用实付而非标价，零现金仍保留收款方但不造付款', () => {
  for (const cash of [17, 0]) {
    const state = createGame();
    state.players[0].position = 6;
    state.players[0].cash = cash;
    state.deeds[8].owner = 1;
    const [move, rent] = applyAction(state, { type: 'roll' }, () => 0);
    const cue = settlementCue(rent, BOARD[move.to], nameOf);
    assert.equal(rent.amount, 34);
    assert.deepEqual([cue.amount, cue.delta, cue.creditor], [cash, cash ? -cash : 0, 1]);
    assert.equal(cue.caption, '镜湖岸 · 你 → 青玄');
    assert.equal(cue.label, '租 你→青玄');
    assert.equal(cue.result, cash ? '−17' : '未支付');
  }
});

test('同一税关只在停留时产生费用回执，途经没有收支；钱庄零补助与未支付区分', () => {
  for (const steps of [2, 3]) {
    const state = createGame();
    state.phase = 'route';
    state.players[0].position = 2;
    state.stepsLeft = steps;
    const [move, tax] = applyAction(state, { type: 'route', tile: 24 });
    assert.ok(move.path.includes(25));
    if (steps === 3) assert.equal(tax, undefined);
    else {
      const cue = settlementCue(tax, BOARD[move.to], nameOf);
      assert.deepEqual([cue.label, cue.result], ['市集关', '−70']);
      assert.equal(cue.delta, -70);
    }
  }
  const cue = settlementCue({ type: 'facility', seat: 0, tile: 28, amount: 0 }, BOARD[28], nameOf);
  assert.equal(cue.result, '无补助');
  assert.equal(cue.delta, 0);
});
