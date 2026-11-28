import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAction, assetValue, BOARD, chooseAction, createGame, legalActions, MAX_ROUNDS, rentAt, START_BONUS } from './engine.mjs';
import { turnControls } from './game.mjs';

const use = (state, type, tile) => applyAction(state, tile === undefined ? { type } : { type, tile });

function roll(state, steps, eventSample = 0.4) {
  const first = Math.max(1, steps - 6);
  const to = (state.players[state.seat].position + steps) % BOARD.length;
  const samples = [(first - 0.5) / 6, (steps - first - 0.5) / 6];
  if (BOARD[to].kind === 'event') samples.push(eventSample);
  let read = 0;
  const effects = applyAction(state, { type: 'roll' }, () => samples[read++]);
  assert.equal(read, samples.length);
  return effects;
}

function playTurn(state, steps, { buy = false, upgrade } = {}) {
  roll(state, steps);
  if (state.phase === 'purchase') use(state, buy ? 'buy' : 'pass');
  if (upgrade !== undefined) use(state, 'upgrade', upgrade);
  use(state, 'end');
}

function idleOpponents(state) {
  playTurn(state, 12);
  playTurn(state, 12);
}

function fourRounds({ debtorBuild = true, creditorTile = 20 } = {}) {
  const state = createGame();
  playTurn(state, 11, { buy: true }); // 你：长乐巷
  playTurn(state, 12);
  idleOpponents(state);
  playTurn(state, 11, { buy: true }); // 你：白玉坊
  playTurn(state, 8, { buy: true }); // 青玄：天河街
  idleOpponents(state);
  playTurn(state, 12, { buy: true, upgrade: debtorBuild ? 11 : undefined }); // 你：银杏街，凑组
  playTurn(state, 11);
  idleOpponents(state);
  playTurn(state, 8, { upgrade: debtorBuild ? 11 : undefined }); // 你：商税
  playTurn(state, 12, { buy: true, upgrade: creditorTile }); // 青玄：望星阁，凑组
  idleOpponents(state);
  return state;
}

function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

test('买地后须凑齐同组才能升级，同一回合只能升级一次，地契本金计入资产', () => {
  const state = createGame();
  assert.deepEqual(legalActions(state), [{ type: 'roll' }]);
  assert.throws(() => use(state, 'end'), /不能/);
  assert.deepEqual(roll(state, 2)[0], { type: 'move', seat: 0, from: 0, to: 2, steps: 2, dice: [1, 1] });
  assert.deepEqual(legalActions(state), [{ type: 'buy' }, { type: 'pass' }]);
  use(state, 'buy');
  assert.deepEqual(state.deeds[2], { owner: 0, level: 0 });
  assert.equal(state.players[0].cash, 900);
  assert.equal(assetValue(state, 0), 1000);
  assert.throws(() => use(state, 'upgrade', 2), /不能/);
  use(state, 'end');
  const [, rent] = roll(state, 2);
  assert.deepEqual(rent, { type: 'rent', seat: 1, amount: 22, paid: 22, creditor: 0 });
  assert.equal(state.players[0].cash, 922);
  assert.equal(state.players[1].cash, 978);
  use(state, 'end');
  playTurn(state, 6);
  playTurn(state, 12);

  playTurn(state, 11);
  playTurn(state, 12);
  playTurn(state, 6);
  playTurn(state, 7);

  assert.equal(state.round, 3);
  assert.deepEqual(roll(state, 12)[1], { type: 'start', seat: 0, amount: START_BONUS });
  assert.equal(state.players[0].position, 1);
  const assets = assetValue(state, 0);
  use(state, 'buy');
  assert.equal(rentAt(state, 2), 44);
  assert.deepEqual(chooseAction(state, 'easy'), { type: 'upgrade', tile: 1 });
  assert.deepEqual(chooseAction(state, 'normal'), { type: 'upgrade', tile: 2 });
  use(state, 'upgrade', 2);
  assert.equal(rentAt(state, 2), 88);
  assert.equal(state.players[0].cash, 952);
  assert.equal(assetValue(state, 0), assets);
  assert.throws(() => use(state, 'upgrade', 1), /不能/);
  use(state, 'end');
  const [, bonus, upgradedRent] = roll(state, 12);
  assert.equal(bonus.amount, START_BONUS);
  assert.deepEqual(upgradedRent, { type: 'rent', seat: 1, amount: 88, paid: 88, creditor: 0 });
  assert.equal(state.players[1].cash, 978 + START_BONUS - 88);
});

test('落点抽事件并实际收付，地税交银行；选购不读取骰子或事件随机源', () => {
  const state = createGame();
  assert.equal(chooseAction(state, 'hard').type, 'roll');
  const [, gain] = roll(state, 3, 0.01);
  assert.deepEqual(gain, { type: 'event', seat: 0, name: '拾得宝匣', delta: 160 });
  assert.equal(state.players[0].cash, 1160);
  use(state, 'end');
  const [, loss] = roll(state, 3, 0.99);
  assert.deepEqual(loss, { type: 'event', seat: 1, name: '商会摊费', delta: -180, amount: 180, paid: 180, creditor: null });
  assert.equal(state.players[1].cash, 820);
  use(state, 'end');
  assert.deepEqual(roll(state, 6)[1], { type: 'tax', seat: 2, amount: 90, paid: 90, creditor: null });
  assert.deepEqual(state.players.map(player => player.cash), [1160, 820, 910, 1000]);
  use(state, 'end');
  roll(state, 5);
  const forbiddenRandom = () => assert.fail('管理阶段不应读取随机结果');
  assert.deepEqual(chooseAction(state, 'hard'), { type: 'buy' });
  applyAction(state, { type: 'buy' }, forbiddenRandom);
  applyAction(state, { type: 'end' }, forbiddenRandom);
});

test('欠租时只转移所剩现金，升级地契全部重置，轮转跳过破产座位', () => {
  const state = fourRounds();
  assert.equal(state.deeds[11].level, 2);
  const [, affordableRent] = roll(state, 2);
  assert.equal(affordableRent.paid, 200);
  assert.equal(state.players[0].cash, 10);
  use(state, 'end');
  playTurn(state, 12, { upgrade: 20 });
  idleOpponents(state);
  roll(state, 11);
  assert.equal(state.players[0].cash, 190);
  assert.deepEqual(['easy', 'normal', 'hard'].map(mode => chooseAction(state, mode).type), ['buy', 'pass', 'pass']);
  use(state, 'buy');
  use(state, 'end');
  playTurn(state, 5);
  idleOpponents(state);
  const creditorCash = state.players[1].cash;
  const [, rent, bankrupt] = roll(state, 12);
  assert.deepEqual(rent, { type: 'rent', seat: 0, amount: 92, paid: 50, creditor: 1 });
  assert.deepEqual(bankrupt, { type: 'bankruptcy', seat: 0 });
  assert.equal(state.players[1].cash, creditorCash + 50);
  assert.equal(state.players[0].bankrupt, true);
  assert.equal(assetValue(state, 0), 0);
  for (const tile of [7, 10, 11, 22]) assert.deepEqual(state.deeds[tile], { owner: null, level: 0 });
  assert.deepEqual([state.round, state.seat, state.phase], [7, 1, 'roll']);
  playTurn(state, 12);
  idleOpponents(state);
  assert.deepEqual([state.round, state.seat, state.phase], [8, 1, 'roll']);
});

test('困难会为可升级地契留钱，并依照公开未来落点的租金上调现金线', () => {
  const upgrade = fourRounds();
  roll(upgrade, 8);
  assert.equal(upgrade.players[0].position, 2);
  assert.deepEqual(chooseAction(upgrade, 'normal'), { type: 'buy' });
  assert.deepEqual(chooseAction(upgrade, 'hard'), { type: 'pass' });
  use(upgrade, 'pass');
  assert.deepEqual(chooseAction(upgrade, 'hard'), { type: 'upgrade', tile: 10 });

  for (const highRent of [false, true]) {
    const state = fourRounds({ debtorBuild: false, creditorTile: 19 });
    playTurn(state, 2);
    playTurn(state, 12, { upgrade: highRent ? 19 : undefined });
    idleOpponents(state);
    roll(state, 12);
    assert.equal(state.players[0].position, 8);
    assert.equal(state.players[0].cash - BOARD[8].price, 350);
    assert.equal(rentAt(state, 19), highRent ? 368 : 184);
    assert.deepEqual(chooseAction(state, 'normal'), { type: 'buy' });
    assert.deepEqual(chooseAction(state, 'hard'), { type: highRent ? 'pass' : 'buy' });
  }
});

test('最后一轮最后一个座位结束才封盘，并列按同一名次显示', () => {
  const state = createGame();
  for (let turn = 0; turn < MAX_ROUNDS * 4 - 1; turn += 1) playTurn(state, 12);
  assert.deepEqual([state.round, state.seat, state.phase], [MAX_ROUNDS, 3, 'roll']);
  const [, start] = roll(state, 12);
  assert.equal(start.type, 'start');
  assert.equal(state.result, null);
  use(state, 'end');
  assert.equal(state.phase, 'finished');
  assert.equal(state.result.reason, 'round-limit');
  assert.deepEqual(state.result.winners, [0, 1, 2, 3]);
  assert.deepEqual(state.result.ranking.map(({ rank, assets }) => [rank, assets]), [[1, 2800], [1, 2800], [1, 2800], [1, 2800]]);
  assert.deepEqual(legalActions(state), []);
  assert.throws(() => use(state, 'roll'), /不能/);
});

test('固定骰序完整对局只有合法有限操作，唯一存活者即时胜出', () => {
  for (const mode of ['easy', 'normal', 'hard']) {
    const state = createGame();
    const random = seeded(96);
    for (let turn = 0; !state.result; turn += 1) {
      const legal = legalActions(state);
      const decision = chooseAction(state, mode);
      assert.ok(turn < MAX_ROUNDS * 4 * 4);
      assert.ok(legal.length <= 17);
      assert.ok(legal.some(action => action.type === decision.type && action.tile === decision.tile));
      applyAction(state, decision, random);
    }
    assert.equal(chooseAction(state, mode), null);
    if (mode === 'easy') {
      assert.equal(state.result.reason, 'survivor');
      assert.deepEqual(state.result.winners, [3]);
      assert.equal(state.round, 18);
      assert.deepEqual(state.result.ranking.map(({ rank, bankrupt }) => [rank, bankrupt]), [[1, false], [2, true], [2, true], [2, true]]);
    }
  }
});

test('交互只放行当前阶段和所选升级，锁定动画与电脑回合不提交', () => {
  const state = fourRounds({ debtorBuild: false });
  const enabled = (selected, moving = false) => turnControls(state, selected, moving).enabled;
  assert.deepEqual(enabled(11), [{ type: 'roll' }]);

  roll(state, 8); // 落到柳溪街，正在查阅的长乐巷不能成为买地或升级目标。
  assert.deepEqual(enabled(11, true), []);
  assert.deepEqual(enabled(11), [{ type: 'buy' }, { type: 'pass' }]);
  use(state, 'pass');
  const { upgradeable } = turnControls(state, 2, false);
  assert.deepEqual(upgradeable, [10, 11]);
  assert.deepEqual(enabled(2), [{ type: 'end' }]);
  assert.deepEqual(enabled(11), [{ type: 'upgrade', tile: 11 }, { type: 'end' }]);
  use(state, 'upgrade', 11);
  assert.deepEqual(enabled(10), [{ type: 'end' }]);
  assert.deepEqual(enabled(10, true), []);
  use(state, 'end');
  assert.deepEqual(turnControls(state, 10, false), {
    phaseActions: [{ type: 'roll' }], enabled: [], upgradeable: [],
  });
});
