import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseAiAction, createMatch, isWinning, TILE_NAMES } from './engine.mjs';
import { interactionFor } from './game.mjs';

const SEATS = [0, 1, 2, 3];
const MODES = ['easy', 'normal', 'hard'];
const pass = { kind: 'pass' };
const hu = { kind: 'hu' };
const discard = tile => ({ kind: 'discard', tile });
const drawEvent = (seat, source, slot) => ({ kind: 'draw', seat, source, slot });
const has = (view, kind) => view.legal.some(action => action.kind === kind);
const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const fullWall = () => Array.from({ length: 136 }, (_, index) => index >> 2);
const sevenWait = (tile, pairs = [27, 28, 29, 30, 31, 32]) => [...pairs.flatMap(pair => [pair, pair]), tile];

// 反解 Fisher–Yates：只控制公开的随机输入，不修改对局内部或跳过合法行动。
function arrangedMatch(hands, { draws = [], supplements = [], seed = 9 } = {}) {
  const target = Array(136).fill(null);
  for (const [seat, hand] of hands.entries()) {
    if (!hand) continue;
    for (const [index, tile] of hand.entries()) target[135 - index * 4 - seat] = tile;
  }
  for (const [index, tile] of draws.entries()) target[82 - index] = tile;
  for (const [index, tile] of supplements.entries()) target[index] = tile;
  const unassigned = fullWall();
  for (const tile of target) {
    if (tile === null) continue;
    const index = unassigned.indexOf(tile);
    assert.notEqual(index, -1, `夹具超过四张 ${TILE_NAMES[tile]}`);
    unassigned.splice(index, 1);
  }
  const random = seeded(seed);
  for (let index = unassigned.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [unassigned[index], unassigned[swap]] = [unassigned[swap], unassigned[index]];
  }
  for (const [index, tile] of target.entries()) if (tile === null) target[index] = unassigned.pop();
  const pool = fullWall();
  const inputs = [];
  for (let index = 135; index > 0; index--) {
    const swap = pool.indexOf(target[index]);
    assert.ok(swap >= 0 && swap <= index);
    inputs.push((swap + 0.5) / (index + 1));
    [pool[index], pool[swap]] = [pool[swap], pool[index]];
  }
  let calls = 0;
  const match = createMatch({ random: () => inputs[calls++] });
  assert.equal(calls, 135);
  return match;
}

function play(match, seat, action) {
  assert.ok(match.act(seat, action), `席 ${seat} 的操作不合法：${JSON.stringify(action)}`);
}

function respond(match, intentions = {}) {
  for (const seat of [3, 2, 1, 0]) {
    const view = match.view(seat);
    if (view.phase !== 'claim' || !view.legal.length) continue;
    play(match, seat, intentions[seat] ?? pass);
  }
}

function discardDrawn(match) {
  const { current } = match.view(0);
  const { drawn, phase } = match.view(current);
  assert.equal(phase, 'discard');
  assert.notEqual(drawn, null);
  play(match, current, discard(drawn));
  respond(match);
}

function reachLastDraw(match) {
  while (match.view(0).wallLeft) discardDrawn(match);
  const final = match.view(3);
  assert.deepEqual([final.current, final.phase, final.wallLeft, final.result], [3, 'discard', 0, null]);
  assert.deepEqual(final.events.at(-1), drawEvent(3, 'normal', 0));
  return final;
}

function assertTileConservation(match) {
  const views = SEATS.map(seat => match.view(seat));
  const tableTiles = views.flatMap((view, seat) => {
    const { melds, river } = view.players[seat];
    return [...view.hand, ...river, ...melds.flatMap(meld => meld.tiles)];
  });
  assert.equal(tableTiles.length + views[0].wallLeft, 136);
  const counts = new Map();
  for (const tile of tableTiles) counts.set(tile, (counts.get(tile) ?? 0) + 1);
  assert.ok([...counts].every(([tile, count]) => TILE_NAMES[tile] && count <= 4));
}

test('全副 136 张开局，东家先打；四面子一对及七种对子才按本口径成牌', () => {
  const match = createMatch({ random: seeded(1) });
  assertTileConservation(match);
  const east = match.view(0);
  assert.deepEqual(east.players.map(player => player.concealed), [14, 13, 13, 13]);
  assert.deepEqual([east.wallStart, east.wallLeft], [0, 83]);
  assert.ok(east.legal.every(action => action.kind === 'discard'));
  assert.deepEqual(match.view(1).legal, []);
  assert.equal(match.act(1, discard(match.view(1).hand[0])), false);
  assert.equal(match.act(0, discard(99)), false);
  assert.deepEqual(match.view(0), east);
  play(match, 0, discard(30));
  assert.deepEqual(match.view(0).events, [{ kind: 'discard', seat: 0, riverIndex: 0 }, drawEvent(1, 'normal', 82)]);
  assert.equal(isWinning([0, 0, 0, 1, 2, 3, 9, 10, 11, 33, 33, 33, 32, 32]), true);
  assert.equal(isWinning([0, 1, 2, 9, 10, 11, 18, 19, 20, 31, 31], 1), true);
  assert.equal(isWinning([...sevenWait(3), 3]), true);
  assert.equal(isWinning([27, 27, 27, 27, 28, 28, 29, 29, 30, 30, 31, 31, 32, 32]), false);
  assert.equal(isWinning([7, 8, 9, 18, 19, 20, 28, 29, 30, 33, 33], 1), false);
});

test('同一弃牌先胡再碰／杠再吃；只有下家能吃且不受提交顺序影响', () => {
  const at = 4;
  const match = arrangedMatch([[at], [3, 5], [at, at, 3, 5], sevenWait(at)]);
  play(match, 0, discard(at));
  assert.deepEqual(match.view(0).events, [{ kind: 'discard', seat: 0, riverIndex: 0 }]);
  assert.ok(match.view(1).legal.some(action => action.kind === 'chi' && action.start === 3));
  assert.ok(has(match.view(2), 'peng'));
  assert.ok(!has(match.view(2), 'chi'));
  assert.ok(has(match.view(3), 'hu'));
  play(match, 1, { kind: 'chi', start: 3 });
  assert.deepEqual(match.view(0).events, []);
  play(match, 2, { kind: 'peng' });
  assert.equal(match.view(0).phase, 'claim');
  assert.deepEqual(match.view(0).events, []);
  assert.equal(match.act(2, pass), false);
  play(match, 3, hu);
  assert.deepEqual(match.view(0).result, { kind: 'win', winner: 3, from: 0, tile: at });
  assert.deepEqual(match.view(0).events, [{ kind: 'hu', seat: 3 }]);
  assert.equal(match.act(1, pass), false);
  assertTileConservation(match);

  const pong = arrangedMatch([[at], [3, 5], [at, at]]);
  play(pong, 0, discard(at));
  respond(pong, { 1: { kind: 'chi', start: 3 }, 2: { kind: 'peng' } });
  const view = pong.view(2);
  assert.equal(view.current, 2);
  assert.equal(view.wallLeft, 83);
  assert.equal(view.drawn, null);
  assert.ok(view.legal.every(action => action.kind === 'discard'));
  assert.deepEqual(view.players[0].river, []);
  assert.deepEqual(view.players[2].melds, [{ kind: 'peng', tiles: [at, at, at], source: 0, taken: at }]);
  assert.deepEqual(pong.view(0).events, [{ kind: 'peng', seat: 2, meldIndex: 0 }]);
  assertTileConservation(pong);

  const chow = arrangedMatch([[at], [3, 5]]);
  play(chow, 0, discard(at));
  respond(chow, { 1: { kind: 'chi', start: 3 } });
  const taken = chow.view(1);
  assert.deepEqual([taken.current, taken.drawn, taken.wallLeft], [1, null, 83]);
  assert.deepEqual(taken.players[1].melds[0], { kind: 'chi', tiles: [3, 4, 5], source: 0, taken: at });
  assert.deepEqual(chow.view(0).events, [{ kind: 'chi', seat: 1, meldIndex: 0 }]);
  assertTileConservation(chow);
});

test('多人同胡由离弃牌者最近的座位截胡，只结算一家', () => {
  const at = 4;
  const match = arrangedMatch([[at], sevenWait(at, [9, 10, 18, 22, 24, 33]), null, sevenWait(at)]);
  play(match, 0, discard(at));
  play(match, 3, hu);
  assert.equal(match.view(0).result, null);
  respond(match, { 1: hu });
  assert.deepEqual(match.view(0).result, { kind: 'win', winner: 1, from: 0, tile: at });
});

test('明杠、暗杠、补杠各从牌墙另一端补一张，暗杠花色隔离且补杠不抢', () => {
  const closed = arrangedMatch([[31, 31, 31, 31]], { supplements: [27] });
  play(closed, 0, { kind: 'gangClosed', tile: 31 });
  const east = closed.view(0);
  assert.deepEqual([east.current, east.drawn, east.wallLeft, east.hand.length], [0, 27, 82, 11]);
  assert.deepEqual(east.players[0].melds, [{ kind: 'gangClosed', tiles: [31, 31, 31, 31] }]);
  assert.deepEqual(closed.view(1).players[0].melds, [{ kind: 'gangClosed', tiles: [null, null, null, null] }]);
  assert.equal(closed.view(1).drawn, null);
  assertTileConservation(closed);

  const open = arrangedMatch([[20], null, [20, 20, 20]], { supplements: [28] });
  play(open, 0, discard(20));
  respond(open, { 2: { kind: 'gangOpen' } });
  const west = open.view(2);
  assert.deepEqual([west.current, west.drawn, west.wallLeft, west.hand.length], [2, 28, 82, 11]);
  assert.deepEqual(west.players[2].melds, [{ kind: 'gangOpen', tiles: [20, 20, 20, 20], source: 0, taken: 20 }]);
  assert.deepEqual(open.view(0).events, [{ kind: 'gangOpen', seat: 2, meldIndex: 0 }, drawEvent(2, 'supplement', 0)]);
  assertTileConservation(open);

  const waitingWest = [7, 8, 9, 10, 11, 18, 19, 20, 31, 31, 31, 32, 32];
  const upgrade = arrangedMatch([[6], [6, 6, 1, 2, 5, 8, 11, 13, 16, 20, 22, 24, 30], waitingWest], {
    draws: [7, 9, 11, 6], supplements: [32],
  });
  play(upgrade, 0, discard(6));
  assert.ok(has(upgrade.view(2), 'hu'));
  respond(upgrade, { 1: { kind: 'peng' } });
  play(upgrade, 1, discard(30));
  respond(upgrade);
  for (let step = 0; step < 3; step++) discardDrawn(upgrade);
  assert.equal(upgrade.view(1).drawn, 6);
  assert.ok(isWinning([...upgrade.view(2).hand, 6]));
  play(upgrade, 1, { kind: 'gangAdded', tile: 6 });
  const south = upgrade.view(1);
  assert.deepEqual([south.phase, south.current, south.drawn, south.wallLeft], ['discard', 1, 32, 78]);
  assert.deepEqual(south.players[1].melds, [{ kind: 'gangAdded', tiles: [6, 6, 6, 6], source: 0, taken: 6 }]);
  assert.deepEqual(upgrade.view(0).events, [{ kind: 'gangAdded', seat: 1, meldIndex: 0 }, drawEvent(1, 'supplement', 0)]);
  assertTileConservation(upgrade);
});

test('连续杠和随后普摸逐槽消耗同一牌墙；公开事件不共享可变对象', () => {
  const match = arrangedMatch([[31, 31, 31, 31, 32, 32, 32, 0, 1, 5, 8, 10, 12, 15]], { supplements: [32, 27] });
  assert.deepEqual(match.view(0).events, [{ kind: 'deal', seat: 0 }]);
  const first = [{ kind: 'gangClosed', seat: 0, meldIndex: 0 }, drawEvent(0, 'supplement', 0)];
  play(match, 0, { kind: 'gangClosed', tile: 31 });
  const snapshot = match.view(0);
  assert.deepEqual(snapshot.events, first);
  assert.equal(snapshot.drawn, 32);
  snapshot.events[0].meldIndex = 99;
  snapshot.events[1].slot = 99;
  assert.deepEqual(match.view(0).events, first);
  play(match, 0, { kind: 'gangClosed', tile: 32 });
  assert.deepEqual(match.view(0).events, [{ kind: 'gangClosed', seat: 0, meldIndex: 1 }, drawEvent(0, 'supplement', 1)]);
  assert.equal(match.view(0).drawn, 27);
  for (let slot = 82; slot >= 2; slot--) {
    discardDrawn(match);
    const view = match.view(0);
    assert.deepEqual([view.wallStart, view.wallLeft], [2, slot - 2]);
    assert.deepEqual(view.events.at(-1), drawEvent((83 - slot) % 4, 'normal', slot));
  }
  assert.equal(match.view(0).result, null);
  discardDrawn(match);
  assert.deepEqual(match.view(0).events.at(-1), { kind: 'exhaust' });
});

test('变更他家暗手、暗杠与补牌不会改变观察席的表现投影', () => {
  const east = [0, 1, 3, 5, 6, 9, 10, 12, 14, 18, 20, 22, 24, 33];
  const fixtures = [[30, 4, 27], [31, 7, 28]];
  const matches = fixtures.map(([hidden, drawn, supplement], index) =>
    arrangedMatch([east, Array(4).fill(hidden)], { draws: [drawn], supplements: [supplement], seed: index + 1 }));
  for (const [index, match] of matches.entries()) {
    const [hidden, drawn, supplement] = fixtures[index];
    play(match, 0, discard(0));
    respond(match);
    assert.deepEqual(match.view(0).events.at(-1), drawEvent(1, 'normal', 82));
    assert.equal(match.view(1).drawn, drawn);
    assert.equal(match.view(0).drawn, null);
    play(match, 1, { kind: 'gangClosed', tile: hidden });
    assert.equal(match.view(1).drawn, supplement);
    assert.deepEqual(match.view(1).players[1].melds[0].tiles, Array(4).fill(hidden));
    assert.deepEqual(match.view(0).players[1].melds[0].tiles, Array(4).fill(null));
    assert.deepEqual(match.view(0).events, [{ kind: 'gangClosed', seat: 1, meldIndex: 0 }, drawEvent(1, 'supplement', 0)]);
  }
  assert.deepEqual(matches[0].view(0), matches[1].view(0));
});

test('最后一张可以自摸或放铳，牌墙空不能杠，碰后还能弃牌再流局', () => {
  const self = arrangedMatch([null, null, null, sevenWait(7)], { supplements: [7] });
  assert.ok(has(reachLastDraw(self), 'hu'));
  play(self, 3, hu);
  assert.deepEqual(self.view(0).result, { kind: 'win', winner: 3, from: null, tile: 7 });

  const called = arrangedMatch([sevenWait(4), null, null, null], { supplements: [4] });
  reachLastDraw(called);
  play(called, 3, discard(4));
  assert.equal(called.view(0).result, null);
  assert.ok(has(called.view(0), 'hu'));
  respond(called, { 0: hu });
  assert.deepEqual(called.view(0).result, { kind: 'win', winner: 0, from: 3, tile: 4 });

  const closed = arrangedMatch([null, null, null, [20, 20, 20]], { supplements: [20] });
  assert.ok(!has(reachLastDraw(closed), 'gangClosed'));
  assert.equal(closed.act(3, { kind: 'gangClosed', tile: 20 }), false);
  discardDrawn(closed);
  assert.deepEqual(closed.view(0).result, { kind: 'draw' });
  assert.deepEqual(closed.view(0).events.at(-1), { kind: 'exhaust' });

  const lastSupplement = arrangedMatch([null, null, [20, 20, 20]], {
    draws: [...Array(81).fill(null), 20], supplements: [27],
  });
  while (lastSupplement.view(0).wallLeft > 1) discardDrawn(lastSupplement);
  play(lastSupplement, 2, { kind: 'gangClosed', tile: 20 });
  const west = lastSupplement.view(2);
  assert.deepEqual([west.phase, west.current, west.drawn, west.wallLeft, west.result], ['discard', 2, 27, 0, null]);
  assert.deepEqual(west.events.at(-1), drawEvent(2, 'supplement', 0));
  assertTileConservation(lastSupplement);

  const stillCanPong = arrangedMatch([[30, 30, 30, 31], null, null, null], { supplements: [30] });
  reachLastDraw(stillCanPong);
  play(stillCanPong, 3, discard(30));
  const east = stillCanPong.view(0);
  assert.ok(has(east, 'peng') && !has(east, 'gangOpen'));
  respond(stillCanPong, { 0: { kind: 'peng' } });
  assert.deepEqual([stillCanPong.view(0).phase, stillCanPong.view(0).current], ['discard', 0]);
  assert.equal(stillCanPong.view(0).result, null);
  play(stillCanPong, 0, discard(31));
  respond(stillCanPong);
  assert.deepEqual(stillCanPong.view(0).result, { kind: 'draw' });
  assertTileConservation(stillCanPong);
});

test('三档分别选择形搭、效率和公开风险；换他家暗牌及下一张仍决策一致', () => {
  const original = createMatch({ random: seeded(13) }).view(0);
  const first = arrangedMatch([original.hand], { draws: [6], seed: 1 });
  const second = arrangedMatch([original.hand], { draws: [14], seed: 2 });
  assert.deepEqual(first.view(0), second.view(0));
  assert.notDeepEqual(first.view(1).hand, second.view(1).hand);
  for (const player of first.view(0).players) assert.deepEqual(Object.keys(player), ['concealed', 'river', 'melds']);
  const actions = MODES.map(mode => chooseAiAction(first.view(0), mode));
  assert.deepEqual(actions, [discard(8), discard(17), discard(27)]);
  assert.deepEqual(MODES.map(mode => chooseAiAction(second.view(0), mode)), actions);
  for (const [match, draw] of [[first, 6], [second, 14]]) {
    const snapshot = match.view(0);
    snapshot.hand.fill(99);
    snapshot.legal[0].tile = 99;
    snapshot.players[0].river.push(99);
    assert.deepEqual(match.view(0), original);
    play(match, 0, discard(8));
    respond(match);
    assert.equal(match.view(1).drawn, draw);
    assert.equal(match.view(0).drawn, null);
  }

  const publicRisk = (threatDiscard, otherDiscard) => {
    const view = createMatch({ random: seeded(1) }).view(0);
    view.wallLeft = 40;
    view.players[1].river.push(threatDiscard, 2, 9, 10, 12, 13, 14);
    view.players[1].melds.push({ kind: 'peng', tiles: [24, 24, 24] });
    view.players[2].river.push(otherDiscard);
    return view;
  };
  const views = [publicRisk(30, 31), publicRisk(31, 30)];
  // 同一总体可见张数，只有危险对手自己的河不同。
  assert.deepEqual(views.map(view => chooseAiAction(view, 'normal')), [discard(30), discard(30)]);
  assert.deepEqual(views.map(view => chooseAiAction(view, 'hard')), [discard(30), discard(31)]);
});

test('三档固定种子连续出招均合法、守恒、收局；常见单次决策低于一帧', t => {
  for (const mode of MODES) {
    const timings = [];
    for (let seed = 1; seed <= 12; seed++) {
      const match = createMatch({ random: seeded(seed) });
      for (let step = 0; !match.view(0).result; step++) {
        assert.ok(step < 300, `${mode} 第 ${seed} 局未收尾`);
        const table = match.view(0);
        const actor = table.phase === 'discard' ? match.view(table.current)
          : SEATS.map(seat => match.view(seat)).find(view => view.legal.length);
        assert.ok(actor?.legal.length, '有行动阶段却无人能行动');
        const start = performance.now();
        const action = chooseAiAction(actor, mode);
        timings.push(performance.now() - start);
        play(match, actor.seat, action);
        assertTileConservation(match);
      }
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95)];
    t.diagnostic(`${mode}: ${timings.length} 次，P95 ${p95.toFixed(3)} ms`);
    assert.ok(p95 < 16, `${mode} 单次决策 P95 ${p95.toFixed(2)} ms`);
  }
});

test('交互投影保留同点数摸牌的独立槽；锁定与他家摸牌时没有可执行入口', () => {
  const east = [31, 0, 31, 2, 31, 31, 5, 10, 0, 9, 16, 18, 24];
  const matches = [6, 7].map(draw => arrangedMatch([[...east, 0]], { draws: [draw], seed: draw }));
  const opening = matches[0].view(0);
  const ready = interactionFor(opening);
  assert.equal(ready.turn, 0);
  assert.deepEqual(ready.hand.map(slot => slot.tile), [...east].sort((a, b) => a - b).concat(0));
  assert.deepEqual(ready.hand.filter(slot => slot.tile === 0), [
    { tile: 0, slot: 'hand-0', enabled: true }, { tile: 0, slot: 'hand-1', enabled: true },
    { tile: 0, slot: 'drawn', enabled: true },
  ]);
  assert.deepEqual(ready.choices.map(({ label, tiles, enabled }) => [label, tiles, enabled]), [['暗杠', [31], true]]);
  const locked = interactionFor(opening, true);
  assert.ok(locked.hand.every(slot => !slot.enabled));
  assert.equal(locked.choices[0].enabled, false);

  for (const match of matches) discardDrawn(match);
  assert.notEqual(matches[0].view(1).drawn, matches[1].view(1).drawn);
  const waiting = interactionFor(matches[0].view(0));
  assert.deepEqual(waiting, interactionFor(matches[1].view(0)));
  assert.equal(waiting.turn, 1);
  assert.ok(waiting.hand.every(slot => slot.slot !== 'drawn' && !slot.enabled));
  assert.deepEqual(waiting.choices, []);
});

test('交互投影明确区分响应的组合与来源，生效或终局后撤掉旧按钮', () => {
  function claimMatch() {
    const east = [2, 3, 4, 4, 4, 5, 6, 7, 9, 10, 11, 31, 31, 33];
    const match = arrangedMatch([east, null, null, [4]], { draws: [12, 14, 27] });
    for (let step = 0; step < 3; step++) discardDrawn(match);
    play(match, 3, discard(4));
    return match;
  }
  const match = claimMatch();
  const view = match.view(0);
  const response = interactionFor(view);
  assert.equal(response.turn, null);
  assert.deepEqual(response.claim, { seat: 3, tile: 4, index: 0 });
  assert.ok(response.hand.every(slot => !slot.enabled));
  assert.deepEqual(response.choices.map(({ action, label, tiles, from }) => [action, label, tiles, from?.seat]), [
    [hu, '胡', [4], 3], [{ kind: 'peng' }, '碰', [4], 3], [{ kind: 'gangOpen' }, '明杠', [4], 3],
    ...[2, 3, 4].map(start => [{ kind: 'chi', start }, '吃', [start, start + 1, start + 2], 3]),
    [pass, '过', [], undefined],
  ]);
  assert.ok(response.choices.every(choice => choice.enabled));
  assert.ok(interactionFor(view, true).choices.every(choice => !choice.enabled));

  play(match, 0, response.choices.find(choice => choice.action.start === 4).action);
  respond(match);
  const after = interactionFor(match.view(0));
  assert.equal(after.turn, 0);
  assert.equal(after.claim, null);
  assert.ok(after.hand.every(slot => slot.enabled && slot.slot !== 'drawn'));
  assert.deepEqual(after.choices, []);

  const winning = claimMatch();
  play(winning, 0, hu);
  respond(winning);
  const end = interactionFor(winning.view(0));
  assert.equal(end.turn, null);
  assert.equal(end.claim, null);
  assert.ok(end.hand.every(slot => !slot.enabled));
  assert.deepEqual(end.choices, []);
});
