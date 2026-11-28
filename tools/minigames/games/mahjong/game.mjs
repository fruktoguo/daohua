import { chooseAiAction, createMatch, TILE_NAMES, WINDS } from './engine.mjs';

export const game = {
  title: '麻将',
  modeLabel: '难度',
  options: [
    { value: 'easy', label: '简单' },
    { value: 'normal', label: '普通' },
    { value: 'hard', label: '困难' },
  ],
  defaultMode: 'normal',
};

const PIPS = [
  [[15, 21]],
  [[15, 12], [15, 30]],
  [[7, 10], [15, 21], [23, 32]],
  [[8, 12], [22, 12], [8, 30], [22, 30]],
  [[8, 10], [22, 10], [15, 21], [8, 32], [22, 32]],
  [[8, 9], [22, 9], [8, 21], [22, 21], [8, 33], [22, 33]],
  [[7, 8], [15, 12], [23, 16], [8, 25], [22, 25], [8, 34], [22, 34]],
  [[8, 8], [22, 8], [8, 17], [22, 17], [8, 26], [22, 26], [8, 35], [22, 35]],
  [[6, 9], [15, 9], [24, 9], [6, 21], [15, 21], [24, 21], [6, 33], [15, 33], [24, 33]],
];
const INK = '#203a33';
const RED = '#a0342d';
const GREEN = '#266451';
const BLUE = '#235568';
const svg = body => `<svg viewBox="0 0 30 42" focusable="false" aria-hidden="true">${body}</svg>`;
const glyph = (text, y, size, color) =>
  `<text class="mahjong-glyph" x="15" y="${y}" font-size="${size}" fill="${color}" text-anchor="middle">${text}</text>`;

const TILE_ART = TILE_NAMES.map((_, tile) => {
  if (tile < 9) return svg(glyph('一二三四五六七八九'[tile], 17, 17, INK) + glyph('萬', 36, 18, RED));
  if (tile === 9) return svg(
    `<path d="M5 34Q15 31 24 24M15 32l-1 6M19 30l1 5M8 34l2-6" fill="none" stroke="${GREEN}" stroke-width="2.3" stroke-linecap="round"/>
    <path d="M5 26q3-7 8-8c1-4 1-8 5-11 4-2 8 1 7 5-1 5-6 4-6 8 1 7-5 10-14 10l4-4Z" fill="${GREEN}"/>
    <path d="m24 9 4 2-4 2z" fill="${RED}"/><circle cx="21.5" cy="10.5" r="1" fill="#f9ebc7"/>
    <path d="M10 25q4 1 7-5m-1 6 3-3" fill="none" stroke="#b8c490" stroke-width="1.2" stroke-linecap="round"/>`,
  );
  if (tile < 18) {
    return svg(PIPS[tile - 9].map(([x, y], index) => {
      const color = (tile === 13 && index === 2) || (tile === 15 && index < 3) ? RED : GREEN;
      return `<path d="M${x} ${y - 4}v8" stroke="${color}" stroke-width="3.4" stroke-linecap="round"/>
        <path d="M${x - 2.25} ${y}h4.5" stroke="${color}" stroke-width="1.25" stroke-linecap="round"/>`;
    }).join(''));
  }
  if (tile === 18) return svg(
    `<circle cx="15" cy="21" r="10" fill="none" stroke="${BLUE}" stroke-width="2.2"/>
    <circle cx="15" cy="21" r="6.5" fill="none" stroke="${GREEN}" stroke-width="1.4"/>
    <circle cx="15" cy="21" r="3.6" fill="${RED}"/>`,
  );
  if (tile < 27) {
    return svg(PIPS[tile - 18].map(([x, y], index) => {
      const color = tile === 22 && index === 2 || tile === 24 && index < 3 ? RED : index % 2 ? GREEN : BLUE;
      return `<circle cx="${x}" cy="${y}" r="3.3" fill="none" stroke="${color}" stroke-width="1.55"/>
        <circle cx="${x}" cy="${y}" r="1" fill="${color}"/>`;
    }).join(''));
  }
  if (tile < 33) return svg(glyph('東南西北中發'[tile - 27], 30, 24, tile === 31 ? RED : tile === 32 ? GREEN : INK));
  return svg(`<rect x="5" y="6" width="20" height="30" rx="2" fill="none" stroke="${BLUE}" stroke-width="2"/>
    <rect x="8" y="9" width="14" height="24" rx="1" fill="none" stroke="${BLUE}" stroke-width=".75"/>`);
});

const SEAT_AREAS = ['east', 'south', 'west', 'north'];
const MOVE_LABELS = { hu: '胡', chi: '吃', peng: '碰', gangOpen: '杠', gangClosed: '杠', gangAdded: '杠', pass: '过' };
const MELD_LABELS = { chi: '吃', peng: '碰', gangOpen: '明杠', gangClosed: '暗杠', gangAdded: '补杠' };

const tileFace = (tile, extra = '') => tile === null
  ? `<span class="mahjong-tile mahjong-tile--back ${extra}" aria-hidden="true"></span>`
  : `<span class="mahjong-tile ${extra}" role="img" aria-label="${TILE_NAMES[tile]}" title="${TILE_NAMES[tile]}">${TILE_ART[tile]}</span>`;

function handTile(tile, drawn, playable) {
  const extra = drawn ? 'mahjong-tile--drawn' : '';
  return playable
    ? `<button class="mahjong-tile mahjong-tile--play ${extra}" type="button" data-e2e="discard" data-tile="${tile}" aria-label="打${TILE_NAMES[tile]}" title="${TILE_NAMES[tile]}">${TILE_ART[tile]}</button>`
    : tileFace(tile, extra);
}

function actionButtons(view) {
  const actions = view.legal.filter(action => action.kind !== 'discard');
  const ownTurn = view.phase === 'discard';
  return actions.map(action => {
    let tiles = [];
    if (action.kind === 'chi') tiles = [action.start, action.start + 1, action.start + 2];
    else if (action.tile !== undefined) tiles = [action.tile];
    const variations = action.kind === 'chi'
      ? actions.filter(entry => entry.kind === 'chi').length > 1
      : tiles.length && actions.filter(entry => entry.tile !== undefined).length > 1;
    const label = action.kind === 'hu' && ownTurn ? '自摸' : MELD_LABELS[action.kind] ?? MOVE_LABELS[action.kind];
    const caption = tiles.map(tile => TILE_NAMES[tile]).join('、');
    const detail = caption ? ` ${caption}` : '';
    return `<button type="button" class="mahjong-action${action.kind === 'hu' ? ' mahjong-action--win' : ''}"
      data-e2e="${action.kind === 'pass' ? 'skip' : 'claim'}" data-action="${action.kind}"
      ${action.tile === undefined ? '' : `data-tile="${action.tile}"`}
      ${action.start === undefined ? '' : `data-start="${action.start}"`} aria-label="${label}${detail}" title="${label}${detail}">
      ${MOVE_LABELS[action.kind]}${variations ? `<span class="mahjong-action-tiles" aria-hidden="true">${tiles.map(tile => tileFace(tile)).join('')}</span>` : ''}
    </button>`;
  }).join('');
}

function seatMarkup(wind, seat) {
  return `<section class="mahjong-seat mahjong-seat--${SEAT_AREAS[seat]}" data-seat="${seat}">
    <div class="mahjong-seat-label">
      <span class="mahjong-wind">${wind}</span><img class="mahjong-portrait" alt="">
      <strong class="mahjong-name"></strong>${seat === 0 ? '<span class="mahjong-dealer">庄</span>' : ''}
      <span class="mahjong-concealed"></span>
    </div>
    <div class="mahjong-melds" aria-label="副露"></div>
  </section>`;
}

function riverMarkup(wind, seat) {
  return `<div class="mahjong-river mahjong-river--${SEAT_AREAS[seat]}" data-river-seat="${seat}">
    <span class="mahjong-river-wind">${wind}</span><div class="mahjong-river-tiles" aria-label="${wind}家牌河"></div>
  </div>`;
}

export function mountGame(ui, mode) {
  const root = document.createElement('div');
  root.className = 'mahjong-table';
  root.innerHTML = `<div class="mahjong-stage">
    ${WINDS.map(seatMarkup).join('')}
    <div class="mahjong-center">
      ${WINDS.map(riverMarkup).join('')}
      <div class="mahjong-indicator"><span class="mahjong-wall"><i aria-hidden="true"></i>余牌 <b></b></span>
        <span class="mahjong-pending" hidden></span></div>
    </div>
  </div>
  <div class="mahjong-actions" aria-label="操作" hidden></div>
  <div class="mahjong-hand" role="group" aria-label="你的手牌"></div>`;
  ui.field.append(root);
  const match = createMatch();
  const hand = root.querySelector('.mahjong-hand');
  const controls = root.querySelector('.mahjong-actions');
  const wall = root.querySelector('.mahjong-wall b');
  const pending = root.querySelector('.mahjong-pending');
  const seats = Array.from(root.querySelectorAll('.mahjong-seat'), (node, seat) => {
    const portrait = node.querySelector('.mahjong-portrait');
    node.querySelector('.mahjong-name').textContent = ui.players[seat].name;
    if (ui.players[seat].src) portrait.src = ui.players[seat].src;
    else portrait.hidden = true;
    return { node, concealed: node.querySelector('.mahjong-concealed'), melds: node.querySelector('.mahjong-melds') };
  });
  const rivers = Array.from(root.querySelectorAll('.mahjong-river'), node => ({
    node, tiles: node.querySelector('.mahjong-river-tiles'),
  }));
  const markup = new WeakMap();
  const updateMarkup = (node, content) => {
    if (markup.get(node) === content) return;
    markup.set(node, content);
    node.innerHTML = content;
  };
  const nameOf = seat => ui.players[seat].name;
  const describesWin = outcome => outcome.from === null ? '自摸' : '胡牌';

  let disposed = false;
  let timer = null;
  let lastVisible = '';
  let myView = match.view(0);
  let lastStatus = '';

  function render(view) {
    const { phase, current, drawn, legal, last, result } = view;
    const responding = phase === 'claim' && legal.length > 0;
    const active = result?.winner ?? (result ? null : (phase === 'claim' ? last.seat : current));
    const latest = last ? `${last.seat}:${last.index}:${last.tile}` : '';
    for (const [seat, player] of view.players.entries()) {
      const slot = seats[seat];
      slot.node.classList.toggle('mahjong-seat--active', seat === active || seat === 0 && responding);
      const count = `${player.concealed}`;
      if (slot.concealed.textContent !== count) slot.concealed.textContent = count;
      slot.concealed.setAttribute('aria-label', `${count}张暗牌`);
      updateMarkup(slot.melds, player.melds.map(meld =>
        `<div class="mahjong-meld" title="${MELD_LABELS[meld.kind]}" aria-label="${MELD_LABELS[meld.kind]}">${meld.tiles.map((tile, index) =>
          tileFace(tile, meld.source !== undefined && index === meld.tiles.indexOf(meld.taken) ? 'mahjong-tile--called' : ''),
        ).join('')}</div>`,
      ).join(''));
      const river = rivers[seat];
      river.node.classList.toggle('mahjong-river--active', seat === active);
      updateMarkup(river.tiles, player.river.map((tile, index) => tileFace(tile,
        last?.seat === seat && last.index === index ? 'mahjong-tile--latest' : '',
      )).join(''));
      if (last?.seat === seat && latest !== lastVisible) river.tiles.scrollTop = river.tiles.scrollHeight;
    }
    lastVisible = latest;
    wall.textContent = view.wallLeft;
    pending.hidden = phase !== 'claim';
    updateMarkup(pending, phase === 'claim' ? `<b>${WINDS[last.seat]}出</b>${tileFace(last.tile)}` : '');
    const sorted = view.hand.slice().sort((a, b) => a - b);
    if (drawn !== null) sorted.splice(sorted.lastIndexOf(drawn), 1);
    const playable = phase === 'discard' && current === 0;
    updateMarkup(hand, sorted.map(tile => handTile(tile, false, playable)).join('') +
      (drawn === null ? '' : handTile(drawn, true, playable)));
    const choices = actionButtons(view);
    updateMarkup(controls, choices);
    controls.hidden = !choices;
    const text = result?.kind === 'draw' ? '流局'
      : result ? `${nameOf(result.winner)}${describesWin(result)}`
        : phase === 'claim' ? (responding ? `回应${nameOf(last.seat)}` : '等待回应')
          : `${nameOf(current)}出牌`;
    if (text !== lastStatus) ui.setStatus(text);
    lastStatus = text;
  }

  function schedule() {
    if (disposed || myView.phase === 'end' || myView.legal.length) return;
    if (myView.phase === 'discard') {
      timer = setTimeout(() => playAi(myView.current), 180);
      return;
    }
    for (let distance = 1; distance < 4; distance++) {
      const seat = (myView.last.seat + distance) % 4;
      if (!match.view(seat).legal.length) continue;
      timer = setTimeout(() => playAi(seat), 135);
      return;
    }
  }

  function playAi(seat) {
    timer = null;
    if (!disposed) commit(seat, chooseAiAction(match.view(seat), mode));
  }

  function commit(seat, action) {
    if (disposed || !match.act(seat, action)) return;
    clearTimeout(timer);
    timer = null;
    const priorEvent = myView.event.kind;
    myView = match.view(0);
    if (action.kind === 'discard') ui.play('move');
    if (MELD_LABELS[myView.event.kind] && (priorEvent !== myView.event.kind || action.kind.startsWith('gang'))) {
      ui.play('score');
    }
    render(myView);
    const outcome = myView.result;
    if (!outcome) {
      schedule();
      return;
    }
    ui.play('end');
    if (outcome.kind === 'draw') ui.result({ title: '流局' });
    else {
      const rows = [['胡牌', TILE_NAMES[outcome.tile]]];
      if (outcome.from !== null) rows.push(['放铳', nameOf(outcome.from)]);
      ui.result({ title: `${nameOf(outcome.winner)}${describesWin(outcome)}`, rows });
    }
  }

  function onClick(event) {
    const button = event.target.closest('button[data-e2e]');
    if (!button) return;
    const { e2e, action, tile, start } = button.dataset;
    commit(0, {
      kind: e2e === 'discard' ? 'discard' : action,
      tile: tile === undefined ? undefined : Number(tile),
      start: start === undefined ? undefined : Number(start),
    });
  }

  root.addEventListener('click', onClick);
  render(myView);
  ui.play('deal');
  return () => {
    disposed = true;
    clearTimeout(timer);
    root.removeEventListener('click', onClick);
    root.remove();
  };
}
