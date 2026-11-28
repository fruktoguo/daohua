import { CARD_ASPECT, PIPS } from '../../../../frontend/src/components/doudizhu/doudizhuArt.ts'
import { canDeal, canMove, createGame, dealRow, getHint, getPhase, movableStart, moveCards, undoMove } from './engine.mjs'

export const game = {
  title: '蜘蛛纸牌',
  modeLabel: '花色',
  options: [{ value: 'one', label: '单色' }, { value: 'two', label: '双色' }, { value: 'four', label: '四色' }],
  defaultMode: 'one',
}

// 沿用斗地主的四个花色图章；只在角标处把点数与花色横排，以便叠牌仍可读。
const SUITS = {
  spade: ['黑桃', 'M16 1C12 8 2 12 2 20c0 7 8 10 13 4-1 5-3 8-5 10h12c-3-3-5-6-5-10 5 6 13 3 13-4C30 12 20 8 16 1Z'],
  heart: ['红桃', 'M16 33C12 27 1 19 1 11 1 1 13-2 16 8 20-2 31 1 31 11c0 8-11 16-15 22Z'],
  club: ['梅花', 'M16 2c-8 0-11 10-5 14-8-5-15 6-8 12 4 4 10 1 12-3-1 5-3 8-5 9h12c-3-2-5-5-5-9 4 6 12 7 14 0 3-8-5-14-11-9 7-6 3-14-4-14Z'],
  diamond: ['方片', 'M16 1C12 8 7 14 1 18c6 5 11 11 15 17 4-6 9-12 15-17-6-4-11-10-15-17Z'],
}
const RANKS = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' }
const COURT_MARKS = {
  11: 'M25 18c2-18 33-18 38 0Z',
  12: 'm28 17 3-10 8 5 5-9 6 9 7-5 3 10Z',
  13: 'm25 15 2-12 9 7 7-9 7 9 10-7 2 12Z',
}
const suitSymbols = `<svg class="spider-symbols" aria-hidden="true"><defs>${Object.entries(SUITS).map(([suit, [, path]]) =>
  `<symbol id="spider-suit-${suit}" viewBox="0 0 32 36"><path d="${path}"/></symbol>`).join('')}</defs></svg>`
const stamp = (suit, x, y, w, h) => `<use href="#spider-suit-${suit}" x="${x}" y="${y}" width="${w}" height="${h}"/>`
const suitIcon = (suit) => `<svg class="spider-suit" viewBox="0 0 32 36" aria-hidden="true">${stamp(suit, 0, 0, 32, 36)}</svg>`
const rankLabel = (rank) => RANKS[rank] ?? rank

function faceArt(rank, suit) {
  const pips = PIPS[rank === 2 ? 15 : rank]
  let art
  if (pips) {
    art = pips.map(([x, y]) => {
      const cx = 24 + (x - 1) * 14, cy = 30 + (y - 1) * 13
      const pip = stamp(suit, cx - 5.5, cy - 6.2, 11, 12.4)
      return y > 3 ? `<g transform="rotate(180 ${cx} ${cy})">${pip}</g>` : pip
    }).join('')
  } else if (rank === 1) {
    art = `<path d="m38 22 22 32-22 32-22-32Z" fill="none" stroke="currentColor" opacity=".2"/>${stamp(suit, 21, 34, 34, 40)}`
  } else {
    art = `<path d="m38 22 24 32-24 32-24-32Z" fill="#ebe2c3" stroke="#b5a16a"/>
      <path d="${COURT_MARKS[rank]}" transform="translate(-4 33)" fill="#b99c54"/>
      <path d="${COURT_MARKS[rank]}" transform="translate(80 75) rotate(180)" fill="#b99c54"/>
      ${stamp(suit, 31, 47, 14, 15)}`
  }
  return `<svg class="spider-art" viewBox="0 0 76 108" aria-hidden="true">${art}</svg>`
}

const faces = new Map(Object.keys(SUITS).map((suit) => [suit, Array.from({ length: 13 }, (_, i) => {
  const rank = i + 1
  return `${faceArt(rank, suit)}<span class="spider-corner" aria-hidden="true">${rankLabel(rank)}${suitIcon(suit)}</span>`
})]))

export function mountGame(ui, mode) {
  const root = document.createElement('div')
  root.className = 'spider-root'
  root.dataset.e2e = 'spider'
  root.style.setProperty('--spider-aspect', String(1 / CARD_ASPECT))
  root.innerHTML = `${suitSymbols}
    <div class="spider-toolbar">
      <span class="spider-tally">收组 <strong class="spider-count" data-e2e="completed"></strong><span class="spider-sets" aria-hidden="true"></span></span>
      <div class="spider-actions">
        <button type="button" class="spider-button" data-e2e="hint">提示</button>
        <button type="button" class="spider-button" data-e2e="undo">撤销</button>
        <button type="button" class="spider-button spider-deal" data-e2e="deal">补牌 <b class="spider-remaining"></b></button>
      </div>
    </div>
    <div class="spider-tableau" data-e2e="spider-board" role="group" aria-label="蜘蛛纸牌牌列"></div>`
  const tableau = root.querySelector('.spider-tableau')
  const count = root.querySelector('.spider-count'), sets = root.querySelector('.spider-sets')
  const hintButton = root.querySelector('[data-e2e="hint"]'), undoButton = root.querySelector('[data-e2e="undo"]')
  const deal = root.querySelector('[data-e2e="deal"]')
  const remaining = root.querySelector('.spider-remaining')
  ui.field.append(root)

  let state = createGame(mode)
  let phase, selected, hint, message

  function markChoices() {
    for (const [col, pile] of Array.from(tableau.children).entries()) {
      const target = selected && canMove(state, { ...selected, to: col })
      const cards = pile.querySelectorAll('.spider-card')
      for (const [index, card] of cards.entries()) {
        const picked = selected?.from === col && index === selected.start
        const carried = selected?.from === col && index >= selected.start
        card.setAttribute('aria-pressed', String(picked))
        card.toggleAttribute('data-spider-selected', carried)
        card.toggleAttribute('data-spider-anchor', picked)
        card.toggleAttribute('data-spider-hint-source', hint?.type === 'move' && hint.from === col && index === hint.start)
      }
      const tip = pile.lastElementChild
      tip.toggleAttribute('data-spider-target', !!target)
      tip.toggleAttribute('data-spider-hint-target', hint?.type === 'move' && hint.to === col)
    }
    deal.toggleAttribute('data-spider-hint-target', hint?.type === 'deal')
    const blocked = state.stock.length > 0 && !canDeal(state)
    ui.setStatus(message || (phase === 'won' ? '胜利' : phase === 'stuck' ? '无路可走' :
      selected ? `已选 ${state.columns[selected.from].cards.length - selected.start} 张` :
      blocked ? '有空列，不能补牌' : `步数 ${state.moves}`))
  }

  function drawCards(previous, movedTo) {
    const before = new Set(previous?.columns.flatMap(({ cards }) => cards.map(({ id }) => id)) ?? [])
    tableau.innerHTML = state.columns.map(({ hidden, cards }, col) => {
      const backs = '<span class="spider-back" data-e2e="back" aria-hidden="true"></span>'.repeat(hidden.length)
      const movable = movableStart(cards)
      const fronts = cards.map(({ id, suit, rank }, index) => {
        const placed = previous && col === movedTo && !previous.columns[col].cards.some((card) => card.id === id)
        const effect = !before.has(id) ? ' data-spider-turn' : placed ? ' data-spider-arrive' : ''
        return `<button type="button" class="spider-card" data-e2e="card" data-index="${index}" data-rank="${rank}" data-suit="${suit}"
          aria-label="${SUITS[suit][0]}${rankLabel(rank)}" ${index >= movable ? 'data-spider-movable' : ''}${effect}>
          <span class="spider-paper">${faces.get(suit)[rank - 1]}</span></button>`
      }).join('')
      return `<div class="spider-pile" data-e2e="column" data-col="${col}" role="group" aria-label="第 ${col + 1} 列，暗牌 ${hidden.length} 张">
        ${backs}${fronts || '<button type="button" class="spider-empty" data-e2e="empty" aria-label="空列"></button>'}</div>`
    }).join('')
  }

  function syncRound(previous, movedTo) {
    phase = getPhase(state)
    root.dataset.phase = phase
    root.dataset.moves = String(state.moves)
    const groups = state.completed.length
    count.textContent = `${groups}/8`
    sets.innerHTML = Array.from({ length: 8 }, (_, i) => {
      const suit = state.completed[i]?.[0].suit
      return suit ? `<span class="spider-set" data-suit="${suit}">${suitIcon(suit)}</span>` : '<span class="spider-set"></span>'
    }).join('')
    const rows = state.stock.length / 10
    remaining.textContent = String(rows)
    deal.disabled = !canDeal(state)
    deal.title = deal.disabled && rows ? '有空列，不能补牌' : `补牌（余 ${rows} 排）`
    undoButton.disabled = !state.previous || phase === 'won'
    hintButton.disabled = phase !== 'playing'
    drawCards(previous, movedTo)
    markChoices()
  }

  function clearChoices() {
    selected = hint = null
    message = ''
  }

  function apply(next, sound, movedTo) {
    if (!next) return
    const before = state
    const refocus = tableau.contains(document.activeElement)
    state = next
    clearChoices()
    syncRound(sound === 'undo' ? state : before, movedTo)
    if (refocus && phase === 'playing') tableau.children[movedTo ?? 0].lastElementChild.focus({ preventScroll: true })
    if (phase === 'won') {
      ui.play('end')
      ui.result({ title: '胜利', rows: [['收组', '8/8'], ['步数', String(state.moves)]] })
    } else if (state.completed.length > before.completed.length) ui.play('score')
    else ui.play(sound === 'undo' ? 'move' : sound)
  }

  function showHint() {
    clearChoices()
    hint = getHint(state)
    if (hint?.type === 'move') message = `提示：第 ${hint.from + 1} 列 → 第 ${hint.to + 1} 列`
    else message = hint?.type === 'deal' ? '提示：可补牌' : '暂无有效提示'
    markChoices()
  }

  function onClick(event) {
    const action = event.target.closest('.spider-button')?.dataset.e2e
    if (action === 'undo') return apply(undoMove(state), 'undo')
    if (action === 'deal') return apply(dealRow(state), 'deal')
    if (action === 'hint') return showHint()
    const pile = event.target.closest('.spider-pile')
    if (!pile || phase !== 'playing') return
    const col = Number(pile.dataset.col)
    if (selected && selected.from !== col) {
      const next = moveCards(state, { ...selected, to: col })
      if (next) return apply(next, 'move', col)
      hint = null
      message = '此列不能接牌'
    } else {
      const card = event.target.closest('.spider-card')
      const start = card && Number(card.dataset.index)
      const wasPicked = selected?.from === col && selected.start === start
      const guide = hint?.from === col && hint.start === start ? hint : null
      clearChoices()
      if (card && !wasPicked) {
        if (card.hasAttribute('data-spider-movable')) {
          selected = { from: col, start }
          hint = guide
        } else message = '不能一起移动'
      }
    }
    markChoices()
  }

  root.addEventListener('click', onClick)
  clearChoices()
  syncRound()
  ui.play('deal')
  return () => {
    root.removeEventListener('click', onClick)
    root.remove()
  }
}
