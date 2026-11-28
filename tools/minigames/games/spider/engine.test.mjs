import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canDeal, canMove, createGame, dealRow, getHint, getPhase, moveCards, undoMove } from './engine.mjs'

function seeded(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

function fixture() {
  let id = 0
  const card = (rank, suit = 'spade') => ({ id: id++, rank, suit })
  const pile = (cards, hidden = []) => ({ cards, hidden })
  const state = (piles, stock = [], completed = []) => ({
    columns: Array.from({ length: 10 }, (_, i) => piles[i] ?? pile([])),
    stock, completed, moves: 0, previous: null,
  })
  const run = (high = 13, low = 1, suit = 'spade') =>
    Array.from({ length: high - low + 1 }, (_, i) => card(high - i, suit))
  return { card, pile, state, run }
}

const allCards = (state) =>
  [...state.stock, ...state.completed.flat(), ...state.columns.flatMap(({ hidden, cards }) => [...hidden, ...cards])]

function assertConserved(state, suits) {
  const cards = allCards(state)
  assert.equal(cards.length, 104)
  assert.equal(new Set(cards.map(({ id }) => id)).size, 104)
  const counts = new Map()
  for (const { rank, suit } of cards) {
    const key = `${suit}:${rank}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  assert.equal(counts.size, suits.length * 13)
  for (const suit of suits) {
    for (let rank = 1; rank <= 13; rank++) assert.equal(counts.get(`${suit}:${rank}`), 8 / suits.length)
  }
}

test('三档发牌均为 104 张、十列一张明牌，按档位等量分配花色', () => {
  const suits = ['spade', 'heart', 'club', 'diamond']
  for (const [mode, count] of [['one', 1], ['two', 2], ['four', 4]]) {
    const state = createGame(mode, seeded(38))
    assert.deepEqual(state, createGame(mode, seeded(38)))
    assert.equal(state.stock.length, 50)
    assert.deepEqual(state.columns.map(({ hidden }) => hidden.length), [5, 5, 5, 5, 4, 4, 4, 4, 4, 4])
    assert.ok(state.columns.every(({ cards }) => cards.length === 1))
    assert.equal(getPhase(state), 'playing')
    assertConserved(state, suits.slice(0, count))
  }
})

test('只移动连续同花色的明牌尾串，可接异花色大一阶或空列；露底时翻一张', () => {
  const { card, pile, state } = fixture()
  const hiddenFirst = card(13), hiddenLast = card(4)
  const before = state([
    pile([card(10), card(8), card(7, 'heart'), card(6, 'heart')], [card(12)]),
    pile([card(8, 'club')]),
    pile([card(9)]),
    pile([card(4), card(3)], [hiddenFirst, hiddenLast]),
  ])

  assert.equal(moveCards(before, { from: 0, start: 0, to: 4 }), null)
  assert.equal(moveCards(before, { from: 0, start: 1, to: 2 }), null)
  assert.equal(moveCards(before, { from: 0, start: -1, to: 4 }), null)
  assert.equal(moveCards(before, { from: 0, start: 2, to: 2 }), null)
  assert.equal(moveCards(before, { from: 0, start: 2, to: 0 }), null)
  const joined = moveCards(before, { from: 0, start: 2, to: 1 })
  assert.deepEqual(joined.columns[1].cards.map(({ rank, suit }) => [rank, suit]), [
    [8, 'club'], [7, 'heart'], [6, 'heart'],
  ])
  assert.deepEqual(joined.columns[0].cards.map(({ rank }) => rank), [10, 8])
  assert.equal(canMove(joined, { from: 1, start: 0, to: 4 }), false)
  assert.equal(undoMove(joined), before)

  const cleared = moveCards(joined, { from: 3, start: 0, to: 4 })
  assert.deepEqual(cleared.columns[4].cards.map(({ rank }) => rank), [4, 3])
  assert.deepEqual(cleared.columns[3], { hidden: [hiddenFirst], cards: [hiddenLast] })
  assert.deepEqual(undoMove(cleared).columns[3].hidden, [hiddenFirst, hiddenLast])
})

test('移牌凑成整组时按源列、收组列记录各自最后一张暗牌，撤销还原未公开的牌', () => {
  const { card, pile, state, run } = fixture()
  const ace = card(1), tail = run(13, 2)
  const sourceHidden = [card(8, 'heart'), card(5, 'club')]
  const targetHidden = [card(6, 'diamond'), card(9)]
  const before = state([pile(tail, targetHidden), pile([ace], sourceHidden)])
  const snapshot = structuredClone(before)
  const move = { from: 1, start: 0, to: 0 }
  let event
  const next = moveCards(before, move, steps => { event = steps })
  assert.deepEqual(event, {
    placements: [{ col: 1, hidden: 2, cards: [] }, { col: 0, hidden: 2, cards: [...tail, ace] }],
    collections: [{ col: 0, start: 0, slot: 0, cards: [...tail, ace] }],
    reveals: [{ col: 1, card: sourceHidden[1] }, { col: 0, card: targetHidden[1] }],
  })
  assert.deepEqual(next.columns.slice(0, 2), [
    pile([targetHidden[1]], targetHidden.slice(0, -1)),
    pile([sourceHidden[1]], sourceHidden.slice(0, -1)),
  ])
  assert.deepEqual(undoMove(next), snapshot)
})

test('补牌前不得有空列；每次按列补一张，全部五排用尽且撤销能恢复牌堆', () => {
  const { card, pile, state } = fixture()
  const before = state([pile([card(6)]), ...Array.from({ length: 9 }, () => pile([card(7)]))],
    Array.from({ length: 10 }, () => card(1)))
  const withEmpty = moveCards(before, { from: 0, start: 0, to: 1 })
  assert.equal(canDeal(withEmpty), false)
  assert.equal(dealRow(withEmpty), null)
  const filled = moveCards(withEmpty, { from: 1, start: 1, to: 0 })
  assert.equal(canDeal(filled), true)

  const suits = ['spade', 'heart', 'club', 'diamond']
  let round = createGame('four', seeded(90))
  for (let i = 0; i < 5; i++) {
    const next = dealRow(round)
    assert.equal(next.moves, i + 1)
    assert.equal(next.stock.length, 40 - 10 * i)
    assert.deepEqual(next.columns.map(({ cards }) => cards.at(-1)), round.stock.slice(-10).reverse())
    assert.equal(undoMove(next), round)
    assertConserved(next, suits)
    round = next
  }
  assert.equal(dealRow(round), null)
})

test('异花色完整降序不收组；补牌凑齐 K 至 A 时立即收组并翻开原暗牌', () => {
  const { card, pile, state, run } = fixture()
  const ace = card(1, 'heart')
  const hidden = card(8)
  const before = state([
    pile(run(13, 2), [hidden]),
    pile(run(13, 2, 'heart')),
    ...Array.from({ length: 8 }, () => pile([card(8)])),
  ], [...Array.from({ length: 8 }, () => card(7)), ace, card(1)])
  const next = dealRow(before)
  assert.deepEqual(next.completed.map((group) => group.map(({ rank }) => rank)), [
    [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  ])
  assert.deepEqual(next.columns[0], pile([hidden]))
  assert.equal(next.columns[1].cards.length, 0)

  const mixed = moveCards(state([pile(run(13, 2)), pile([ace])]), { from: 1, start: 0, to: 0 })
  assert.equal(mixed.completed.length, 0)
  assert.equal(mixed.columns[0].cards.length, 13)
})

test('同一排补牌按列保留收组前落点，再记录组槽与露出的暗牌，不泄漏未翻牌', () => {
  const { card, pile, state, run } = fixture()
  const done = Array.from({ length: 4 }, () => run())
  const first = run(13, 2), second = run(13, 2)
  const firstAce = card(1), secondAce = card(1)
  const spare = [...run(), ...run()]
  const row = [firstAce, ...spare.slice(11, 14), secondAce, ...spare.slice(14, 19)]
  const filler = spare.slice(3, 11).map(top => pile([top]))
  const piles = [pile(first, spare.slice(0, 2)), ...filler.slice(0, 3), pile(second, [spare[2]]), ...filler.slice(3)]
  piles.at(-1).hidden = spare.slice(19)
  const before = state(piles, row.slice().reverse(), done)
  assertConserved(before, ['spade'])

  const records = []
  const next = dealRow(before, visual => records.push(visual))
  assert.deepEqual(records, [{
    placements: piles.map(({ hidden, cards }, col) => ({ col, hidden: hidden.length, cards: [...cards, row[col]] })),
    collections: [
      { col: 0, start: 0, slot: 4, cards: [...first, firstAce] },
      { col: 4, start: 0, slot: 5, cards: [...second, secondAce] },
    ],
    reveals: [{ col: 0, card: spare[1] }, { col: 4, card: spare[2] }],
  }])
  assert.deepEqual(next, dealRow(before))
  assert.equal(undoMove(next), before)
  assert.equal(dealRow(next, () => assert.fail('非法补牌没有表现记录')), null)
  assertConserved(next, ['spade'])
})

test('第七组不是终局，第八组仍经合法移牌收牌才胜利且卡牌守恒', () => {
  const { pile, state, run } = fixture()
  const before = state([pile(run(2)), pile(run(13, 3)), pile(run(2)), pile(run(13, 3))], [],
    Array.from({ length: 6 }, () => run()))
  assertConserved(before, ['spade'])
  const hint = getHint(before)
  assert.deepEqual(hint, { type: 'move', from: 0, start: 0, to: 1, reason: 'collect' })

  const seventh = moveCards(before, hint)
  assert.equal(seventh.completed.length, 7)
  assert.equal(getPhase(seventh), 'playing')
  assertConserved(seventh, ['spade'])
  const records = []
  const won = moveCards(seventh, { from: 2, start: 0, to: 3 }, visual => records.push(visual))
  assert.deepEqual(records, [{
    placements: [
      { col: 2, hidden: 0, cards: [] },
      { col: 3, hidden: 0, cards: [...seventh.columns[3].cards, ...seventh.columns[2].cards] },
    ],
    collections: [{ col: 3, start: 0, slot: 7, cards: won.completed.at(-1) }],
    reveals: [],
  }])
  assert.equal(won.completed.length, 8)
  assert.equal(getPhase(won), 'won')
  assert.ok(won.columns.every(({ cards, hidden }) => !cards.length && !hidden.length))
  assert.equal(getHint(won), null)
  assert.equal(undoMove(won), seventh)
  assertConserved(won, ['spade'])
})

test('最后一排补完且无任何合法移牌才判无路，撤销能回到仍可补牌的局面', () => {
  const { pile, state } = fixture()
  const deck = allCards(createGame('one', seeded(37)))
  const take = (rank) => deck.splice(deck.findIndex((card) => card.rank === rank), 1)[0]
  const stock = Array.from({ length: 10 }, (_, i) => take(i < 8 ? 13 : 11))
  const tops = Array.from({ length: 10 }, (_, i) => take(i < 8 ? 1 : 3))
  const before = state(tops.map((top, i) => pile([...deck.slice(i * 8 + 4, i * 8 + 8 + Number(i === 9) * 4), top],
    deck.slice(i * 8, i * 8 + 4))), stock)
  assertConserved(before, ['spade'])
  assert.equal(getPhase(before), 'playing')
  const stuck = dealRow(before)
  assert.equal(getPhase(stuck), 'stuck')
  assert.equal(getHint(stuck), null)
  assert.equal(canDeal(undoMove(stuck)), true)
  assertConserved(stuck, ['spade'])
})

test('提示不读暗牌内容或牌堆顺序，并且不会自动改变牌局', () => {
  const state = createGame('two', seeded(127))
  const original = structuredClone(state)
  const option = getHint(state)
  assert.equal(option?.type, 'move')
  assert.equal(option?.reason, 'reveal')
  assert.ok(canMove(state, option))
  assert.deepEqual(state, original)

  const allHidden = [...state.columns.flatMap(({ hidden }) => hidden), ...state.stock].reverse()
  const lengthOnly = (cards) => new Proxy(cards, {
    get(target, key) {
      if (key === 'length') return target.length
      throw new Error('提示不得读取未公开牌')
    },
  })
  const mixed = {
    ...state,
    columns: state.columns.map(({ cards, hidden }) => ({ cards, hidden: lengthOnly(allHidden.splice(0, hidden.length)) })),
    stock: lengthOnly(allHidden),
  }
  assert.deepEqual(getHint(mixed), option)
})

test('提示优先实际进展，也能提示有下一步收益的腾挪；不建议反向移回或只换空列', () => {
  const { card, pile, state } = fixture()
  const beforeSetup = state([pile([card(7), card(5, 'heart')]), pile([]), pile([card(8)]),
    ...Array.from({ length: 7 }, () => pile([card(2)]))])
  const setup = getHint(beforeSetup)
  assert.deepEqual(setup, { type: 'move', from: 0, start: 1, to: 1, reason: 'prepare' })
  assert.deepEqual(getHint(moveCards(beforeSetup, setup)), { type: 'move', from: 0, start: 0, to: 2, reason: 'clear' })

  const swap = state([pile([card(8)])])
  assert.equal(getPhase(swap), 'playing')
  assert.equal(canMove(swap, { from: 0, start: 0, to: 1 }), true)
  assert.equal(getHint(swap), null)

  const beforeBacktrack = state([pile([card(7, 'heart'), card(6, 'heart')]), pile([card(7)]),
    ...Array.from({ length: 8 }, () => pile([card(13)]))])
  const backtrack = moveCards(beforeBacktrack, { from: 0, start: 1, to: 1 })
  assert.equal(canMove(backtrack, { from: 1, start: 1, to: 0 }), true)
  assert.equal(getHint(backtrack), null)
})

test('没有可提示的移牌时只建议合法补牌，不动牌堆', () => {
  const { card, pile, state } = fixture()
  const before = state(Array.from({ length: 10 }, () => pile([card(11)])), Array.from({ length: 10 }, () => card(6)))
  assert.deepEqual(getHint(before), { type: 'deal' })
  assert.equal(before.stock.length, 10)
  assert.equal(before.moves, 0)
})
