const COLUMN_COUNT = 10
const RUN_SIZE = 13
const WIN_RUNS = 8
const MODE_SUITS = new Map([
  ['one', ['spade']],
  ['two', ['spade', 'heart']],
  ['four', ['spade', 'heart', 'club', 'diamond']],
])

/** 每列分存暗牌和明牌；两个数组的末尾都靠近可操作的一端。 */
export function createGame(mode = 'one', rng = Math.random) {
  const suits = MODE_SUITS.get(mode)
  if (!suits) throw new RangeError(`未知花色档位：${mode}`)
  const stock = []
  for (let copy = 0; copy < WIN_RUNS / suits.length; copy++) {
    for (const suit of suits) {
      for (let rank = 1; rank <= RUN_SIZE; rank++) stock.push({ id: stock.length, suit, rank })
    }
  }
  for (let i = stock.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[stock[i], stock[j]] = [stock[j], stock[i]]
  }

  const piles = Array.from({ length: COLUMN_COUNT }, () => [])
  for (let i = 0; i < 54; i++) piles[i % COLUMN_COUNT].push(stock.pop())
  const columns = piles.map((pile) => ({ hidden: pile.slice(0, -1), cards: pile.slice(-1) }))
  return { columns, stock, completed: [], moves: 0, previous: null }
}

const isSuitLink = (above, below) => above.rank === below.rank + 1 && above.suit === below.suit
const canLand = (card, top) => top === undefined || top.rank === card.rank + 1

/** 只有最末尾连续同花色降序的明牌可以作为一串移动。 */
export function movableStart(cards) {
  let start = Math.max(0, cards.length - 1)
  while (start > 0 && isSuitLink(cards[start - 1], cards[start])) start--
  return start
}

export function canMove(state, { from, start, to }) {
  if (from === to || ![from, start, to].every(Number.isInteger)) return false
  const source = state.columns[from]
  const target = state.columns[to]
  return !!source && !!target && start >= movableStart(source.cards) && start < source.cards.length &&
    canLand(source.cards[start], target.cards.at(-1))
}

export function canDeal(state) {
  return state.stock.length >= COLUMN_COUNT && state.columns.every(({ cards }) => cards.length > 0)
}

/** 找出依次移走所有末尾完整同花色牌组后，仍留在列内的明牌边界。 */
function remainingCards(cards) {
  let end = cards.length
  while (end >= RUN_SIZE && cards[end - 1].rank === 1) {
    const start = end - RUN_SIZE
    let i = end - 1
    while (i > start && isSuitLink(cards[i - 1], cards[i])) i--
    if (i !== start) break
    end = start
  }
  return end
}

function settleColumn(hidden, cards, completed, visual, col) {
  visual?.placements.push({ col, hidden: hidden.length, cards })
  const rest = remainingCards(cards)
  for (let end = cards.length; end > rest; end -= RUN_SIZE) {
    const start = end - RUN_SIZE, group = cards.slice(start, end)
    visual?.collections.push({ col, start, slot: completed.length, cards: group })
    completed.push(group)
  }
  if (rest === 0 && hidden.length > 0) {
    const revealed = hidden.slice(-1)
    visual?.reveals.push({ col, card: revealed[0] })
    return { hidden: hidden.slice(0, -1), cards: revealed }
  }
  return { hidden, cards: rest === cards.length ? cards : cards.slice(0, rest) }
}

const visualSteps = () => ({ placements: [], collections: [], reveals: [] })

/** 可选记录依播放顺序分段；不进入牌局、撤销历史或提示，未公开的牌仅记录张数。 */
export function moveCards(state, move, record) {
  if (!canMove(state, move)) return null
  const { from, start, to } = move
  const { columns: before } = state
  const source = before[from], target = before[to]
  const columns = before.slice(), completed = state.completed.slice()
  const visual = record && visualSteps()
  columns[from] = settleColumn(source.hidden, source.cards.slice(0, start), completed, visual, from)
  columns[to] = settleColumn(target.hidden, target.cards.concat(source.cards.slice(start)), completed, visual, to)
  record?.(visual)
  return { columns, stock: state.stock, completed, moves: state.moves + 1, previous: state }
}

export function dealRow(state, record) {
  if (!canDeal(state)) return null
  const completed = state.completed.slice()
  const visual = record && visualSteps()
  const columns = state.columns.map(({ hidden, cards }, index) =>
    settleColumn(hidden, [...cards, state.stock.at(-1 - index)], completed, visual, index))
  record?.(visual)
  return { columns, stock: state.stock.slice(0, -COLUMN_COUNT), completed, moves: state.moves + 1, previous: state }
}

export const undoMove = (state) => state.previous

function* legalMoves(columns, uniqueEmpty = false) {
  const firstEmpty = uniqueEmpty ? columns.findIndex(({ cards }) => cards.length === 0) : -1
  for (const [from, { cards }] of columns.entries()) {
    for (let start = movableStart(cards); start < cards.length; start++) {
      for (const [to, target] of columns.entries()) {
        const top = target.cards.at(-1)
        if (to === from || (uniqueEmpty && top === undefined && to !== firstEmpty)) continue
        if (canLand(cards[start], top)) yield { from, start, to }
      }
    }
  }
}

export function getPhase(state) {
  if (state.completed.length === WIN_RUNS) return 'won'
  return canDeal(state) || !legalMoves(state.columns).next().done ? 'playing' : 'stuck'
}

function publicColumns(state) {
  return state.columns.map(({ hidden, cards }) => ({
    hidden: hidden.length,
    cards: cards.map(({ rank, suit }) => ({ rank, suit })),
  }))
}

/** 交换同一组列的位置或同牌的物理副本，不产生新牌局。 */
function boardKey(columns) {
  return columns.map(({ hidden, cards }) =>
    `${hidden}:${cards.map(({ rank, suit }) => `${rank}${suit[0]}`).join('.')}`).sort().join('|')
}

function suitConnections(cards) {
  let total = 0, links = 0
  for (let i = 1; i < cards.length; i++) {
    links = isSuitLink(cards[i - 1], cards[i]) ? links + 1 : 0
    total += links
  }
  return total
}

/** 牌面推演在暗牌将翻开时截断；不读暗牌，也不猜翻出的点数。 */
function assessMove(columns, { from, start, to }) {
  const source = columns[from], target = columns[to]
  const after = columns.slice()
  let groups = 0, flips = 0, empty = 0, links = 0
  for (const [index, row] of [
    [from, source.cards.slice(0, start)],
    [to, target.cards.concat(source.cards.slice(start))],
  ]) {
    const previous = columns[index]
    const rest = remainingCards(row)
    const cards = rest === row.length ? row : row.slice(0, rest)
    groups += (row.length - rest) / RUN_SIZE
    if (rest === 0 && previous.hidden > 0) flips++
    if (previous.hidden === 0) empty += Number(rest === 0) - Number(previous.cards.length === 0)
    links += suitConnections(cards) - suitConnections(previous.cards)
    after[index] = { hidden: previous.hidden, cards }
  }
  const score = groups * 10000 + flips * 2000 + empty * 640 + links * 12
  const reason = groups > 0 ? 'collect' : flips > 0 ? 'reveal' : empty > 0 ? 'clear' : 'join'
  return { after, score, reason }
}

/** 先找直接进展，再为确有后续收益的调牌看一步；不把循环或单纯换空列当成建议。 */
export function getHint(state) {
  if (state.completed.length === WIN_RUNS) return null
  const columns = publicColumns(state)
  const seen = new Set([boardKey(columns)])
  let past = state.previous
  for (let i = 0; i < 16 && past && past.stock.length === state.stock.length &&
    past.completed.length === state.completed.length; i++, past = past.previous) {
    seen.add(boardKey(publicColumns(past)))
  }

  let best = null
  const preparations = new Map()
  for (const move of legalMoves(columns, true)) {
    const candidate = { move, ...assessMove(columns, move) }
    const key = boardKey(candidate.after)
    if (seen.has(key)) continue
    if (candidate.score > 0) {
      if (!best || candidate.score > best.score) best = candidate
    } else if (!preparations.has(key)) {
      preparations.set(key, candidate)
    }
  }
  if (best) return { type: 'move', ...best.move, reason: best.reason }

  const setups = [...preparations.values()].sort((a, b) => b.score - a.score).slice(0, 16)
  for (const setup of setups) {
    for (const move of legalMoves(setup.after, true)) {
      const step = assessMove(setup.after, move)
      const score = setup.score + step.score
      if (score <= (best?.score ?? 0) || seen.has(boardKey(step.after))) continue
      best = { move: setup.move, score }
    }
  }
  if (best) return { type: 'move', ...best.move, reason: 'prepare' }
  return canDeal(state) ? { type: 'deal' } : null
}
