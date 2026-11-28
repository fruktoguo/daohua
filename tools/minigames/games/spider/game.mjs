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

const corner = (rank, suit) => `<span class="spider-corner" aria-hidden="true">${rankLabel(rank)}${suitIcon(suit)}</span>`
const faces = new Map(Object.keys(SUITS).map(suit => [suit, Array.from({ length: 13 }, (_, i) =>
  faceArt(i + 1, suit) + corner(i + 1, suit))]))

const backSlot = (attrs) => `<button type="button" disabled aria-hidden="true" ${attrs}><span class="spider-card-back"></span></button>`
const backMarkup = backSlot('class="spider-back" data-e2e="back"')
const pendingMarkup = backSlot('class="spider-card" data-spider-pending')
const emptyMarkup = '<button type="button" class="spider-empty" data-e2e="empty" aria-label="空列"></button>'
const faceSelector = '[data-e2e="card"]'
const landingSelector = '[data-spider-bottom], .spider-empty'
const paper = ({ suit, rank }, covered = false) =>
  `<span class="spider-paper">${covered ? corner(rank, suit) : faces.get(suit)[rank - 1]}</span>`

function drawFront(card, index, slot = document.createElement('button')) {
  const { suit, rank } = card
  slot.className = 'spider-card'
  slot.type = 'button'
  slot.disabled = true
  Object.assign(slot.dataset, { e2e: 'card', index, rank, suit })
  slot.removeAttribute('aria-hidden')
  slot.setAttribute('aria-label', `${SUITS[suit][0]}${rankLabel(rank)}`)
  slot.innerHTML = paper(card)
  return slot
}

function backFlight(kind) {
  const visual = document.createElement('span')
  visual.className = 'spider-flight spider-card-back'
  visual.dataset.e2e = `spider-${kind}-flight`
  return visual
}

function stackRect(first, last) {
  const { left, top, width, height: step } = first.getBoundingClientRect()
  return { left, top, width, height: last.getBoundingClientRect().bottom - top, step }
}

/** 一串只使用一个移动节点，露出的角标和牌尾保持原来的错叠比例。 */
function stackFlight(cards, { height, step }, kind) {
  const visual = document.createElement('span')
  visual.className = 'spider-flight'
  visual.dataset.e2e = `spider-${kind}-flight`
  const lap = 100 * step / height
  visual.style.setProperty('--spider-stack-card', `${100 - lap * (cards.length - 1)}%`)
  visual.style.setProperty('--spider-stack-lap', `${lap}%`)
  visual.innerHTML = cards.map((card, i) =>
    `<span class="spider-stack-cover" data-suit="${card.suit}" style="--spider-stack-top:${lap * i}%">${paper(card, i < cards.length - 1)}</span>`).join('')
  return visual
}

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
  let state = createGame(mode)
  let phase, selected, hint, rejected, message
  let busy = false, drag = null, suppressClick = false
  const heldPiles = new Set()
  tableau.innerHTML = state.columns.map((_, col) =>
    `<div class="spider-pile" data-e2e="column" data-col="${col}" role="group"></div>`).join('')
  sets.innerHTML = '<span class="spider-set"></span>'.repeat(8)
  const piles = Array.from(tableau.children)
  ui.field.append(root)

  function markChoices() {
    for (const [col, pile] of piles.entries()) {
      const target = selected && canMove(state, { ...selected, to: col })
      const cards = pile.querySelectorAll(faceSelector)
      for (const [index, card] of cards.entries()) {
        const picked = selected?.from === col && index === selected.start
        const carried = selected?.from === col && index >= selected.start
        if (card.hasAttribute('data-spider-movable')) card.setAttribute('aria-pressed', String(picked))
        else card.removeAttribute('aria-pressed')
        card.toggleAttribute('data-spider-selected', carried)
        card.toggleAttribute('data-spider-anchor', picked)
        card.toggleAttribute('data-spider-hint-source', hint?.type === 'move' && hint.from === col && index === hint.start)
      }
      const tip = pile.lastElementChild
      tip.toggleAttribute('data-spider-target', !!target)
      tip.toggleAttribute('data-spider-hint-target', hint?.type === 'move' && hint.to === col)
      tip.toggleAttribute('data-spider-rejected', rejected === col)
    }
    deal.toggleAttribute('data-spider-hint-target', hint?.type === 'deal')
    const blocked = state.stock.length > 0 && !canDeal(state)
    ui.setStatus(message || (phase === 'won' ? '胜利' : phase === 'stuck' ? '无路可走' :
      selected ? `已选 ${state.columns[selected.from].cards.length - selected.start} 张` :
      blocked ? '有空列，不能补牌' : `步数 ${state.moves}`))
  }

  function drawPile(col, hidden, cards, opening = false) {
    const pile = piles[col]
    pile.toggleAttribute('data-spider-opening', opening)
    pile.innerHTML = backMarkup.repeat(hidden) + (opening ? pendingMarkup.repeat(cards.length) : '') +
      (hidden || cards.length ? '' : emptyMarkup)
    if (!opening) pile.append(...cards.map((card, index) => drawFront(card, index)))
  }

  function drawGroups(groups = state.completed.length) {
    count.textContent = `${groups}/8`
    for (const [i, slot] of Array.from(sets.children).entries()) {
      const suit = i < groups ? state.completed[i][0].suit : ''
      if ((slot.dataset.suit ?? '') === suit) continue
      if (suit) slot.dataset.suit = suit
      else delete slot.dataset.suit
      slot.innerHTML = suit ? suitIcon(suit) : ''
    }
  }

  function drawStock() {
    const rows = state.stock.length / 10
    remaining.textContent = String(rows)
    remaining.toggleAttribute('data-spider-empty-stock', rows === 0)
    deal.disabled = !canDeal(state)
    deal.title = deal.disabled && rows ? '有空列，不能补牌' : `补牌（余 ${rows} 排）`
  }

  function syncRound(opening = false, redraw = true) {
    phase = getPhase(state)
    root.dataset.phase = phase
    root.dataset.moves = String(state.moves)
    drawGroups()
    drawStock()
    undoButton.disabled = !state.previous || phase === 'won'
    hintButton.disabled = phase !== 'playing'
    state.columns.forEach(({ hidden, cards }, col) => {
      if (redraw) drawPile(col, hidden.length, cards, opening)
      const pile = piles[col]
      pile.setAttribute('aria-label', `第 ${col + 1} 列，暗牌 ${hidden.length} 张`)
      const movable = movableStart(cards)
      for (const [index, card] of pile.querySelectorAll(faceSelector).entries()) {
        const enabled = phase === 'playing' && index >= movable
        card.disabled = !enabled
        card.toggleAttribute('data-spider-movable', enabled)
        card.toggleAttribute('data-spider-bottom', index === cards.length - 1)
      }
      if (!cards.length) pile.lastElementChild.disabled = phase !== 'playing'
    })
    markChoices()
  }

  function clearChoices() {
    selected = hint = rejected = null
    message = ''
  }

  function holdScrollHeight(pile) {
    if (!tableau.scrollTop || heldPiles.has(pile)) return
    // 临时保留卷动区长度，收组自身不触发滚动取消；用户主动滚动仍立即中断。
    pile.style.minHeight = `${pile.getBoundingClientRect().height}px`
    heldPiles.add(pile)
  }

  async function present(kind, action, finish) {
    busy = true
    root.dataset.spiderAction = kind
    root.setAttribute('aria-busy', 'true')
    let completed = false
    try {
      await ui.motion.run(async fx => {
        if (fx.cancelled) return
        await action(fx)
        completed = !fx.cancelled
      })
    } finally {
      if (!ui.motion.disposed && root.isConnected) {
        busy = false
        delete root.dataset.spiderAction
        root.removeAttribute('aria-busy')
        finish?.(completed)
        for (const pile of heldPiles) pile.style.removeProperty('min-height')
        heldPiles.clear()
      }
    }
  }

  async function turn(fx, slot, card, index, kind) {
    slot.removeAttribute('data-spider-pending')
    slot.previousElementSibling?.removeAttribute('data-spider-preview')
    slot.dataset.spiderTurning = kind
    const revealing = kind === 'reveal'
    // 移走上面的牌后，先露出同一张完整牌背；合拢前不向槽位写入牌面。
    if (revealing) await fx.wait(160)
    if (fx.cancelled) return
    await fx.animate(slot.firstElementChild, [{ transform: 'scaleX(1)' }, { transform: 'scaleX(.06)' }],
      { duration: revealing ? 115 : 68, easing: 'ease-in', fill: 'both' })
    if (fx.cancelled) return
    drawFront(card, index, slot)
    await fx.animate(slot.firstElementChild, [{ transform: 'scaleX(.06)' }, { transform: 'scaleX(1)' }],
      { duration: revealing ? 135 : 84, easing: 'ease-out', fill: 'both' })
    slot.removeAttribute('data-spider-turning')
  }

  async function flyRow(fx, kind, placements) {
    const opening = kind === 'opening'
    const stock = remaining.getBoundingClientRect()
    if (!opening) {
      for (const { col } of placements) {
        const pile = piles[col]
        pile.lastElementChild.removeAttribute('data-spider-bottom')
        pile.lastElementChild.dataset.spiderPreview = ''
        pile.insertAdjacentHTML('beforeend', pendingMarkup)
      }
    }
    const landings = placements.map(({ col, cards }) => {
      const slot = piles[col].lastElementChild
      return { col, card: cards.at(-1), index: cards.length - 1, slot, rect: slot.getBoundingClientRect() }
    })
    await Promise.all(landings.map(async ({ col, card, index, slot, rect }) => {
      await fx.fly(backFlight(kind), stock, rect, {
        duration: opening ? 275 : 355, delay: col * (opening ? 45 : 57),
        lift: 34 + col % 2 * 12, tilt: col % 2 ? -11 : 8, fromScale: 1,
      })
      if (fx.cancelled) return
      delete piles[col].dataset.spiderOpening
      await turn(fx, slot, card, index, kind)
    }))
  }

  async function flyMove(fx, { from, start, to }, cards, origin) {
    const source = piles[from], target = piles[to]
    holdScrollHeight(source)
    Array.from(source.querySelectorAll(faceSelector)).slice(start).forEach(card => card.remove())
    if (!source.lastElementChild) source.innerHTML = emptyMarkup
    const under = target.lastElementChild
    const offset = target.querySelectorAll(faceSelector).length
    if (offset) {
      under.removeAttribute('data-spider-bottom')
      under.dataset.spiderPreview = ''
    } else under.remove()
    const placed = cards.map((card, index) => drawFront(card, offset + index))
    target.append(...placed)
    placed.forEach(card => { card.dataset.spiderLifted = '' })
    const landing = stackRect(placed[0], placed.at(-1))
    await fx.fly(stackFlight(cards, landing, 'move'), origin, landing, { duration: 210, lift: 13, tilt: 4 })
    placed.forEach(card => card.removeAttribute('data-spider-lifted'))
    under?.removeAttribute('data-spider-preview')
  }

  async function collectAndReveal(fx, { collections, reveals }) {
    const pulses = []
    if (collections.length) await fx.wait(85)
    for (const { col, start, slot, cards } of collections) {
      if (fx.cancelled) return
      const pile = piles[col]
      const group = Array.from(pile.querySelectorAll(faceSelector)).slice(start)
      const origin = stackRect(group[0], group.at(-1))
      const target = sets.children[slot].getBoundingClientRect()
      // 同尺寸的飞行层保留整串构图；入槽时围绕真实组槽中心缩小。
      const landing = { ...origin, left: target.left + (target.width - origin.width) / 2,
        top: target.top + (target.height - origin.height) / 2 }
      const under = group[0].previousElementSibling
      if (under?.matches('.spider-card')) under.dataset.spiderPreview = ''
      group.forEach(card => { card.dataset.spiderLifted = '' })
      await fx.fly(stackFlight(cards, origin, 'collect'), origin, landing, {
        duration: 305, lift: 42, tilt: -13, fromScale: 1,
        toScale: Math.min(target.width / origin.width, target.height / origin.height),
      })
      if (fx.cancelled) return
      holdScrollHeight(pile)
      group.forEach(card => card.remove())
      under?.removeAttribute('data-spider-preview')
      if (!pile.lastElementChild) pile.innerHTML = emptyMarkup
      drawGroups(slot + 1)
      pulses.push(fx.burst(target, { count: 3, radius: 15, duration: 185 }))
    }
    if (fx.cancelled) return
    await Promise.all([...pulses, ...reveals.map(({ col, card }) =>
      turn(fx, piles[col].lastElementChild, card, 0, 'reveal'))])
  }

  function apply(next, sound, visual, move, dragOrigin) {
    if (!next) return
    const before = state
    const refocus = tableau.contains(document.activeElement)
    const cards = move && before.columns[move.from].cards.slice(move.start)
    const origin = move && (dragOrigin ?? stackRect(piles[move.from].querySelector(`[data-index="${move.start}"]`),
      piles[move.from].lastElementChild))
    state = next
    clearChoices()
    markChoices()
    if (sound === 'undo') {
      const affected = piles.filter((_, col) => before.columns[col] !== state.columns[col])
      affected.forEach(holdScrollHeight)
      syncRound()
      const restored = affected.map(pile => pile.lastElementChild)
      if (before.stock !== state.stock) restored.push(remaining)
      return present('undo', fx => Promise.all(restored.map(node => fx.animate(node,
        [{ transform: 'translateY(-4px)', opacity: .55 }, { transform: 'none', opacity: 1 }],
        { duration: 190, easing: 'ease-out' }))), () => ui.play('move'))
    }
    return present(sound, async fx => {
      if (move) await flyMove(fx, move, cards, origin)
      else await flyRow(fx, 'deal', visual.placements)
      if (!fx.cancelled) await collectAndReveal(fx, visual)
    }, completed => {
      syncRound(false, !completed)
      if (refocus && phase === 'playing' && (document.activeElement === document.body || tableau.contains(document.activeElement))) {
        piles[move?.to ?? 0].lastElementChild.focus({ preventScroll: true })
      }
      if (phase === 'won') {
        ui.play('end')
        ui.result({ title: '胜利', rows: [['收组', '8/8'], ['步数', String(state.moves)]] })
      } else ui.play(state.completed.length > before.completed.length ? 'score' : sound)
    })
  }

  function showHint() {
    clearChoices()
    hint = getHint(state)
    if (hint?.type === 'move') message = `提示：第 ${hint.from + 1} 列 → 第 ${hint.to + 1} 列`
    else message = hint?.type === 'deal' ? '提示：可补牌' : '暂无有效提示'
    markChoices()
  }

  function reject(col, text, lifted) {
    clearChoices()
    rejected = col
    message = text
    markChoices()
    const tip = col === null ? null : piles[col].lastElementChild
    return present('reject', async fx => {
      const feedback = tip && fx.animate(tip,
        [0, -4, 3, -2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 170 })
      if (lifted) {
        const { cards, from, rect, dragRect } = lifted
        from.forEach(card => { card.dataset.spiderLifted = '' })
        await fx.fly(stackFlight(cards, rect, 'return'), dragRect, rect, { duration: 185, lift: 9, tilt: -4 })
        from.forEach(card => card.removeAttribute('data-spider-lifted'))
      }
      await feedback
    }, () => {
      rejected = null
      markChoices()
    })
  }

  function tryMove(move, lifted) {
    let visual
    const next = moveCards(state, move, steps => { visual = steps })
    if (next) return apply(next, 'move', visual, move, lifted?.dragRect)
    return reject(move.to, '此列不能接牌', lifted)
  }

  function onClick(event) {
    if (busy || drag || (event.detail > 0 && suppressClick)) return
    const action = event.target.closest('.spider-button')?.dataset.e2e
    if (action === 'undo') return apply(undoMove(state), 'undo')
    if (action === 'deal') {
      let visual
      const next = dealRow(state, steps => { visual = steps })
      return apply(next, 'deal', visual)
    }
    if (action === 'hint') return showHint()
    if (!tableau.contains(event.target) || phase !== 'playing') return
    const hit = event.target.closest('[data-spider-movable], .spider-empty')
    const col = hit ? Number(hit.parentElement.dataset.col) : null
    if (hit?.matches(landingSelector) && selected && selected.from !== col) {
      const move = { ...selected, to: col }
      if (canMove(state, move)) return tryMove(move)
    }
    // 不能接牌的可移动牌可直接改选；暗牌和列背景只取消选择。
    const start = hit?.hasAttribute('data-spider-movable') ? Number(hit.dataset.index) : null
    const wasPicked = selected?.from === col && selected?.start === start
    clearChoices()
    if (start !== null && !wasPicked) selected = { from: col, start }
    markChoices()
  }

  function onPointerDown(event) {
    if (!event.isPrimary || event.button !== 0 || drag) return
    suppressClick = false
    if (busy || phase !== 'playing') return
    const card = event.target.closest('[data-spider-movable]')
    if (!card) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, card,
      board: tableau.getBoundingClientRect(), scroll: tableau.scrollTop }
  }

  function boardUnchanged({ board, scroll }) {
    const { left, top, width, height } = tableau.getBoundingClientRect()
    return scroll === tableau.scrollTop && left === board.left && top === board.top &&
      width === board.width && height === board.height
  }

  function dropSlot({ clientX, clientY }) {
    const slot = document.elementFromPoint(clientX, clientY)?.closest(landingSelector)
    return tableau.contains(slot) ? slot : null
  }

  function onPointerMove(event) {
    if (event.pointerId !== drag?.id) return
    if (busy || !(event.buttons & 1)) return cancelDrag()
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.visual) {
      if (Math.hypot(dx, dy) < 6) return
      // 触屏横移才拿起牌；纵向手势仍由牌桌滚动处理。
      if (event.pointerType === 'touch' && Math.abs(dx) <= Math.abs(dy)) return cancelDrag()
      if (!boardUnchanged(drag)) return cancelDrag()
      const from = Number(drag.card.parentElement.dataset.col), start = Number(drag.card.dataset.index)
      const pile = piles[from], { hidden, cards: faces } = state.columns[from]
      const stack = Array.from(pile.querySelectorAll(faceSelector)).slice(start)
      const cards = faces.slice(start)
      const rect = stackRect(stack[0], stack.at(-1))
      const bounds = root.getBoundingClientRect()
      const visual = stackFlight(cards, rect, 'drag')
      Object.assign(visual.style, { left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px` })
      visual.setAttribute('aria-hidden', 'true')
      root.setPointerCapture(event.pointerId)
      // 明牌全拿起时原槽自然露底；部分拿起时只把实际末暗牌的图案移进腾出的牌位。
      const back = start && hidden.length ? pile.children[hidden.length - 1] : null
      if (back) {
        back.style.setProperty('--spider-drag-back-offset', `${rect.top - back.getBoundingClientRect().top}px`)
        back.dataset.spiderDragBack = ''
      }
      clearChoices()
      selected = { from, start }
      markChoices()
      stack.forEach(card => { card.dataset.spiderLifted = '' })
      root.append(visual)
      Object.assign(drag, { move: selected, from: stack, cards, rect, visual, back })
    }
    drag.visual.style.transform = `translate3d(${dx}px,${dy}px,0)`
    const target = dropSlot(event)
    if (target !== drag.target) {
      drag.target?.removeAttribute('data-spider-drag-over')
      if (target?.hasAttribute('data-spider-target')) target.dataset.spiderDragOver = ''
      drag.target = target
    }
  }

  function cancelDrag() {
    const active = drag
    if (!active) return
    drag = null
    suppressClick = true
    active.visual?.remove()
    if (active.back) {
      delete active.back.dataset.spiderDragBack
      active.back.style.removeProperty('--spider-drag-back-offset')
    }
    active.from?.forEach(card => card.removeAttribute('data-spider-lifted'))
    active.target?.removeAttribute('data-spider-drag-over')
    if (root.hasPointerCapture(active.id)) root.releasePointerCapture(active.id)
    clearChoices()
    markChoices()
  }

  function onPointerUp(event) {
    if (event.pointerId !== drag?.id) return
    const active = drag
    if (!boardUnchanged(active)) return cancelDrag()
    if (!active.visual) {
      drag = null
      return
    }
    const target = dropSlot(event)
    const to = target ? Number(target.parentElement.dataset.col) : null
    cancelDrag()
    active.dragRect = { ...active.rect, left: active.rect.left + event.clientX - active.x,
      top: active.rect.top + event.clientY - active.y }
    if (to === null || to === active.move.from) return reject(null, '', active)
    return tryMove({ ...active.move, to }, active)
  }

  function onPointerCancel(event) {
    if (event.pointerId !== drag?.id) return
    if (event.type === 'lostpointercapture' && drag.visual && event.target !== root) return
    cancelDrag()
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return
    // 拿起的按钮被隐藏时可能已失焦，以拖持状态而非焦点决定取消。
    if (drag) return cancelDrag()
    if (!selected || !root.contains(event.target)) return
    clearChoices()
    markChoices()
  }

  const resize = new ResizeObserver(() => { if (drag && !boardUnchanged(drag)) cancelDrag() })
  resize.observe(tableau)
  root.addEventListener('click', onClick)
  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('pointermove', onPointerMove)
  root.addEventListener('pointercancel', onPointerCancel)
  root.addEventListener('lostpointercapture', onPointerCancel)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('scroll', cancelDrag, true)
  window.addEventListener('resize', cancelDrag)
  document.addEventListener('keydown', onKeyDown)
  document.addEventListener('visibilitychange', cancelDrag)
  clearChoices()
  syncRound(true)
  present('opening', fx => flyRow(fx, 'opening', state.columns.map(({ cards }, col) => ({ col, cards }))),
    completed => syncRound(false, !completed))
  ui.play('deal')
  return () => {
    cancelDrag()
    resize.disconnect()
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('scroll', cancelDrag, true)
    window.removeEventListener('resize', cancelDrag)
    document.removeEventListener('keydown', onKeyDown)
    document.removeEventListener('visibilitychange', cancelDrag)
    root.remove()
  }
}
