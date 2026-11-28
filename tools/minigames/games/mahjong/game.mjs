import { chooseAiAction, createMatch, TILE_NAMES, WALL_SIZE, WALL_STACKS_PER_SIDE, WINDS } from './engine.mjs';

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
const MELD_LABELS = { chi: '吃', peng: '碰', gangOpen: '明杠', gangClosed: '暗杠', gangAdded: '补杠' };
const WALL_ORDER = [2, 1, 0, 3]; // 上、右、下、左，按环绕方向排槽。
// 把连续的 53 个起手槽跨放在两边拐角，各边理完牌后仍有实牌；不移动任何引擎槽。
const wallStackIndex = slot => Math.floor((slot + 26) % WALL_SIZE / 2);

function tileFace(tile, { called = false, latest = false } = {}) {
  if (tile === null) return '<span class="mahjong-tile mahjong-tile--back" aria-hidden="true"></span>';
  return `<span class="mahjong-tile${called ? ' mahjong-tile--called' : ''}${latest ? ' mahjong-tile--latest' : ''}"${latest ? ' data-last-discard' : ''}
    role="img" aria-label="${latest ? '最后弃牌 ' : ''}${TILE_NAMES[tile]}" title="${TILE_NAMES[tile]}">${TILE_ART[tile]}</span>`;
}

function handTile({ tile, slot }) {
  const drawn = slot === 'drawn';
  const name = `${drawn ? '摸牌 ' : ''}${TILE_NAMES[tile]}`;
  return `<button class="mahjong-tile mahjong-tile--play${drawn ? ' mahjong-tile--drawn' : ''}" type="button" disabled
    data-e2e="discard" data-tile="${tile}" data-slot="${slot}" aria-label="${name}" aria-pressed="false" title="${name}">${TILE_ART[tile]}</button>`;
}

function sortedHand({ hand, drawn }) {
  const sorted = hand.slice().sort((a, b) => a - b);
  if (drawn !== null) sorted.splice(sorted.lastIndexOf(drawn), 1);
  return sorted;
}

/** 只从本席投影派生出牌槽位、响应对象和可用操作。 */
export function interactionFor(view, locked = false) {
  const { phase, current, legal, drawn } = view;
  const turn = phase === 'discard' ? current : null;
  const claim = phase === 'claim' ? view.last : null;
  const discards = new Set(legal.filter(action => action.kind === 'discard').map(action => action.tile));
  const slotFor = (tile, slot) => ({ tile, slot, enabled: !locked && discards.has(tile) });
  const hand = sortedHand(view).map((tile, index) => slotFor(tile, `hand-${index}`));
  if (drawn !== null) hand.push(slotFor(drawn, 'drawn'));

  const choices = legal.filter(action => action.kind !== 'discard').map(action => {
    const { kind } = action;
    const from = kind === 'pass' ? null : claim;
    const tile = action.tile ?? from?.tile ?? (kind === 'hu' ? drawn : null);
    const tiles = kind === 'chi' ? [action.start, action.start + 1, action.start + 2]
      : tile === null ? [] : [tile];
    const label = kind === 'hu' ? (claim ? '胡' : '自摸') : kind === 'pass' ? '过' : MELD_LABELS[kind];
    return { action, label, tiles, from, enabled: !locked };
  });
  return { turn, claim, hand, choices };
}

const rect = node => node.getBoundingClientRect();
const GOLD = '#edce8c';
const CELADON = '#aedccd';

function flightTile(kind, tile) {
  const visual = document.createElement('span');
  visual.className = `mahjong-tile mahjong-fx-tile${tile === null ? ' mahjong-tile--back' : ''}`;
  visual.dataset.mahjongFx = kind;
  visual.setAttribute('aria-hidden', 'true');
  if (tile !== null) visual.innerHTML = TILE_ART[tile];
  return visual;
}

function flipTile(fx, node) {
  return fx.animate(node, [
    { transform: 'translateY(-3px) scaleX(.22)', opacity: .65 },
    { transform: 'translateY(0) scaleX(1)', opacity: 1 },
  ], { duration: 85, fill: 'backwards', easing: 'ease-out' });
}

function pulse(fx, node, duration, rise = 2) {
  return fx.animate(node, [
    { transform: 'translateY(0) scale(1)' },
    { transform: `translateY(${-rise}px) scale(1.10)`, offset: .38 },
    { transform: 'translateY(0) scale(1)' },
  ], { duration, easing: 'ease-out' });
}

function actionButtons(choices) {
  return choices.map(({ action, label, tiles, from }) => {
    const detail = tiles.length ? ` ${tiles.map(tile => TILE_NAMES[tile]).join('、')}` : '';
    const source = from ? ` · ${WINDS[from.seat]}家${TILE_NAMES[from.tile]}` : '';
    const name = `${label}${detail}${source}`;
    return `<button type="button" disabled class="mahjong-action${action.kind === 'hu' ? ' mahjong-action--win' : ''}"
      data-e2e="${action.kind === 'pass' ? 'skip' : 'claim'}" data-action="${action.kind}"
      ${action.tile === undefined ? '' : `data-tile="${action.tile}"`}
      ${action.start === undefined ? '' : `data-start="${action.start}"`} aria-label="${name}" title="${name}">
      ${label}${tiles.length ? `<span class="mahjong-action-tiles" aria-hidden="true">${tiles.map(tile => tileFace(tile, { called: tile === from?.tile })).join('')}</span>` : ''}
    </button>`;
  }).join('');
}

function seatMarkup(wind, seat) {
  return `<section class="mahjong-seat mahjong-seat--${SEAT_AREAS[seat]}" data-seat="${seat}">
    <div class="mahjong-seat-label">
      <span class="mahjong-wind">${wind}</span><img class="mahjong-portrait" alt="">
      <strong class="mahjong-name"></strong>${seat === 0 ? '<span class="mahjong-dealer">庄</span>' : ''}
      <span class="mahjong-concealed"><i aria-hidden="true"></i><span></span></span>
    </div>
    <div class="mahjong-melds" aria-label="副露"></div>
  </section>`;
}

function riverMarkup(wind, seat) {
  return `<div class="mahjong-river mahjong-river--${SEAT_AREAS[seat]}" data-river-seat="${seat}">
    <span class="mahjong-river-wind">${wind}</span><div class="mahjong-river-tiles" aria-label="${wind}家牌河"></div>
  </div>`;
}

function wallMarkup() {
  const stacks = '<div class="mahjong-wall-stack"><i></i><i></i></div>'.repeat(WALL_STACKS_PER_SIDE);
  return `<div class="mahjong-wall-ring" aria-hidden="true">${WALL_ORDER.map(seat =>
    `<div class="mahjong-wall-side mahjong-wall-side--${SEAT_AREAS[seat]}">${stacks}</div>`,
  ).join('')}</div>`;
}

export function mountGame(ui, mode) {
  const root = document.createElement('div');
  root.className = 'mahjong-table';
  root.tabIndex = -1;
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', '麻将牌桌');
  root.innerHTML = `<div class="mahjong-stage">
    ${WINDS.map(seatMarkup).join('')}
    <div class="mahjong-center">
      ${wallMarkup()}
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
  const center = root.querySelector('.mahjong-center');
  const wallMark = root.querySelector('.mahjong-wall i');
  const wall = root.querySelector('.mahjong-wall b');
  const stacks = [...root.querySelectorAll('.mahjong-wall-stack')];
  const pending = root.querySelector('.mahjong-pending');
  const seats = Array.from(root.querySelectorAll('.mahjong-seat'), (node, seat) => {
    const portrait = node.querySelector('.mahjong-portrait');
    node.querySelector('.mahjong-name').textContent = ui.players[seat].name;
    if (ui.players[seat].src) portrait.src = ui.players[seat].src;
    else portrait.hidden = true;
    const concealed = node.querySelector('.mahjong-concealed');
    return {
      node, concealed, mark: concealed.firstElementChild, count: concealed.lastElementChild,
      label: node.querySelector('.mahjong-seat-label'), melds: node.querySelector('.mahjong-melds'),
    };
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
  let busy = false;
  let timer = null;
  let stopScrollWait = null;
  let lastVisible = '';
  let myView = match.view(0);
  let lastStatus = '';
  let selected = null;
  let pressed = null;
  const stale = () => disposed || ui.motion.disposed;

  function setConcealed(slot, count) {
    const text = `${count}`;
    if (slot.count.textContent === text) return;
    slot.count.textContent = text;
    slot.concealed.setAttribute('aria-label', `${text}张暗牌`);
  }

  function showWall(start, left) {
    const heights = new Uint8Array(stacks.length);
    for (let slot = start; slot < start + left; slot++) heights[wallStackIndex(slot)]++;
    for (const [index, stack] of stacks.entries()) {
      const height = `${heights[index]}`;
      if (stack.dataset.height !== height) stack.dataset.height = height;
    }
    wall.textContent = left;
  }

  function liftWallTile(slot) {
    const stack = stacks[wallStackIndex(slot)];
    const height = Number(stack.dataset.height);
    // 背牌并无可见身份，两端都先从被消耗的实墩抽走露在最上面那层。
    const box = rect(stack.children[height - 1]);
    stack.dataset.height = height - 1;
    wall.textContent = Number(wall.textContent) - 1;
    return box;
  }

  function render(view) {
    const { phase, last } = view;
    const dealing = view.events[0]?.kind === 'deal';
    const drawingSeat = view.events.find(event => event.kind === 'draw')?.seat;
    if (dealing) showWall(0, WALL_SIZE);
    const latest = last ? `${last.seat}:${last.index}:${last.tile}` : '';
    const previousScroll = rivers.map(({ tiles }) => tiles.scrollTop);
    for (const [seat, player] of view.players.entries()) {
      const slot = seats[seat];
      setConcealed(slot, dealing ? 0 : player.concealed - Number(seat === drawingSeat));
      updateMarkup(slot.melds, player.melds.map(meld => {
        const called = meld.tiles.indexOf(meld.taken);
        const source = meld.source === undefined ? '' : ` · ${WINDS[meld.source]}家${TILE_NAMES[meld.taken]}`;
        const label = `${MELD_LABELS[meld.kind]}${source}`;
        return `<div class="mahjong-meld" role="group" title="${label}" aria-label="${label}">${meld.tiles.map((tile, index) =>
          tileFace(tile, { called: index === called }),
        ).join('')}</div>`;
      }).join(''));
      const river = rivers[seat];
      updateMarkup(river.tiles, player.river.map((tile, index) => tileFace(tile, {
        latest: last?.seat === seat && last.index === index,
      })).join(''));
    }
    pending.hidden = phase !== 'claim';
    updateMarkup(pending, phase === 'claim' ? `<b>${WINDS[last.seat]}家待应</b>${tileFace(last.tile)}` : '');
    renderInteraction(view);
    if (last && latest !== lastVisible) {
      const { tiles } = rivers[last.seat];
      tiles.scrollTop = tiles.scrollHeight;
    }
    lastVisible = latest;
    return rivers.some(({ tiles }, seat) => tiles.scrollTop !== previousScroll[seat]);
  }

  function setStatus(text) {
    if (text !== lastStatus) ui.setStatus(text);
    lastStatus = text;
  }

  function renderInteraction(view) {
    const { turn, claim, hand: slots, choices } = interactionFor(view, busy);
    root.dataset.mahjongPhase = view.phase;
    root.toggleAttribute('data-locked', busy);
    updateMarkup(hand, slots.map(handTile).join(''));
    updateMarkup(controls, actionButtons(choices));
    slots.forEach(({ enabled }, index) => { hand.children[index].disabled = !enabled; });
    choices.forEach(({ enabled }, index) => { controls.children[index].disabled = !enabled; });
    controls.hidden = !choices.length;

    const responding = claim && choices.some(choice => choice.enabled);
    const { result } = view;
    for (const [seat, slot] of seats.entries()) {
      slot.node.toggleAttribute('data-turn', seat === turn);
      if (seat === turn) slot.node.setAttribute('aria-current', 'true');
      else slot.node.removeAttribute('aria-current');
      slot.node.toggleAttribute('data-can-respond', seat === 0 && responding);
      slot.node.toggleAttribute('data-winner', !busy && seat === result?.winner);
      rivers[seat].node.toggleAttribute('data-responding', seat === claim?.seat);
    }
    setStatus(busy ? (view.events[0]?.kind === 'deal' ? '发牌' : '处理中')
      : result?.kind === 'draw' ? '流局'
      : result ? `${nameOf(result.winner)}${describesWin(result)}`
        : claim ? (responding ? `回应${nameOf(claim.seat)}` : '等待回应')
          : `${nameOf(turn)}出牌`);
  }

  function selectTile(button) {
    if (selected === button) return;
    selected?.setAttribute('aria-pressed', 'false');
    selected = button;
    pressed = null;
    selected?.setAttribute('aria-pressed', 'true');
    if (!busy) setStatus(selected ? `${TILE_NAMES[selected.dataset.tile]} · 再按出牌` : `${nameOf(myView.current)}出牌`);
  }

  function capture(view) {
    const tiles = sortedHand(view);
    if (view.drawn !== null) tiles.push(view.drawn);
    return {
      hand: tiles.map((tile, index) => {
        const node = hand.children[index];
        return { tile, node, box: rect(node) };
      }),
      marks: seats.map(slot => rect(slot.mark)),
      river: view.phase === 'claim' ? rect(rivers[view.last.seat].tiles.children[view.last.index]) : null,
    };
  }

  function prepareSteps(view, before, clicked, mask) {
    const take = (tile, node) => {
      const index = before.hand.findIndex(slot => node ? slot.node === node : slot.tile === tile);
      if (index < 0) throw new Error('公开手牌缺少移出的牌槽');
      return before.hand.splice(index, 1)[0].box;
    };
    const steps = view.events.map(({ kind, seat, source: drawSource, slot: wallSlot, riverIndex, meldIndex }) => {
      // 先遮住已提交的落点，让同批后续事件也只在各自落地时出现。
      function land(face, from, node, options, flip = false) {
        mask.add(node);
        const to = rect(node);
        return async fx => {
          if (fx.cancelled) return;
          const origin = typeof from === 'function' ? from() : from;
          await fx.fly(flightTile(kind, face), origin, to, options);
          if (fx.cancelled) return;
          node.classList.remove('mahjong-arriving');
          if (flip) await flipTile(fx, node);
        };
      }
      if (kind === 'deal') {
        // 本席按引擎发牌次序飞向理好的槽；第 53 张单独落到庄家的摸牌位。
        const ownSlots = [];
        view.hand.slice(0, -1).map((tile, dealIndex) => ({ tile, dealIndex }))
          .sort((left, right) => left.tile - right.tile)
          .forEach(({ dealIndex }, index) => { ownSlots[dealIndex] = hand.children[index]; });
        ownSlots.push(hand.lastElementChild);
        const landed = seats.map(() => 0);
        const deals = Array.from({ length: WALL_SIZE - view.wallLeft }, (_, index) => {
          const recipient = index % seats.length;
          const slot = seats[recipient];
          const from = () => liftWallTile(WALL_SIZE - 1 - index);
          const play = recipient === 0
            ? land(null, from, ownSlots[Math.floor(index / seats.length)], {
              duration: 215, lift: 20, tilt: -9,
            }, true)
            : fx => fx.fly(flightTile(kind, null), from(), rect(slot.mark), {
              duration: 215, lift: 20, tilt: 9, toScale: 1.4,
            });
          return async fx => {
            await fx.wait(75 + index * 10);
            if (fx.cancelled) return;
            await play(fx);
            if (!fx.cancelled) setConcealed(slot, ++landed[recipient]);
          };
        });
        return fx => Promise.all(deals.map(play => play(fx)));
      }
      if (kind === 'draw') {
        const from = () => liftWallTile(wallSlot);
        const tilt = drawSource === 'supplement' ? 10 : -10;
        const drawn = seat === 0 && land(null, from, hand.lastElementChild, { duration: 195, lift: 24, tilt }, true);
        return async fx => {
          const slot = seats[seat];
          if (drawn) {
            await drawn(fx);
            if (!fx.cancelled) setConcealed(slot, view.players[seat].concealed);
            return;
          }
          const mark = rect(slot.mark);
          await fx.fly(flightTile(kind, null), from(), mark, { duration: 190, lift: 28, tilt, toScale: 1.55 });
          if (fx.cancelled) return;
          setConcealed(slot, view.players[seat].concealed);
          await Promise.all([
            pulse(fx, slot.concealed, 100),
            fx.burst(mark, { color: CELADON, count: 1, radius: 11, duration: 104 }),
          ]);
        };
      }
      if (kind === 'discard') {
        const tile = view.players[seat].river[riverIndex];
        const node = rivers[seat].tiles.children[riverIndex];
        const source = seat === 0 ? take(tile, clicked) : before.marks[seat];
        const play = land(tile, source, node, { duration: 205, lift: 28, tilt: seat === 1 ? -13 : 13 });
        if (!pending.hidden) mask.add(pending);
        return async fx => {
          await play(fx);
          if (fx.cancelled) return;
          pending.classList.remove('mahjong-arriving');
          await fx.burst(rect(node), { color: GOLD, count: 3, radius: 16, duration: 108 });
        };
      }
      if (meldIndex !== undefined) {
        const meld = view.players[seat].melds[meldIndex];
        const group = seats[seat].melds.children[meldIndex];
        const taken = meld.tiles.indexOf(meld.taken);
        const arrivals = meld.tiles.flatMap((tile, index) => {
          if (kind === 'gangAdded' && index < meld.tiles.length - 1) return [];
          const called = index === taken;
          const from = called ? before.river : seat === 0 ? take(tile) : before.marks[seat];
          // 非本席收拢时手牌先以背面飞行，只在公开副露槽到位后翻开。
          const fromConcealed = seat !== 0 && !called;
          return [land(fromConcealed ? null : tile, from, group.children[index], {
            duration: called ? 235 : 205, delay: index * 23, lift: called ? 31 : 18, tilt: called ? 12 : -9,
          }, fromConcealed && tile !== null)];
        });
        return async fx => {
          await Promise.all(arrivals.map(play => play(fx)));
          if (fx.cancelled) return;
          await Promise.all([
            pulse(fx, seats[seat].label, 138),
            fx.burst(rect(group), { color: kind === 'chi' ? CELADON : GOLD, count: kind.startsWith('gang') ? 6 : 4, radius: 27, duration: 138 }),
          ]);
        };
      }
      if (kind === 'hu') {
        const { from } = view.result;
        const origin = from === null ? (seat === 0 ? hand.lastElementChild : seats[seat].mark)
          : rivers[from].tiles.children[view.last.index];
        const winner = seats[seat].label;
        return fx => Promise.all([
          pulse(fx, origin, 255, 4), pulse(fx, winner, 295, 4),
          fx.burst(rect(origin), { color: GOLD, count: 4, radius: 20, duration: 225 }),
          fx.burst(rect(winner), { color: '#ffda91', count: 8, radius: 46, duration: 285, delay: 62 }),
        ]);
      }
      if (kind === 'exhaust') {
        // 流局从空牌墙发出冷色余波，牌河不移动、不翻开暗手。
        return fx => Promise.all([
          pulse(fx, wallMark, 210),
          fx.animate(center, [{ opacity: 1 }, { opacity: .76, offset: .38 }, { opacity: 1 }], { duration: 310 }),
          fx.burst(rect(wallMark), { color: CELADON, count: 2, radius: 48, duration: 300 }),
        ]);
      }
      throw new Error(`未知麻将表现事件：${kind}`);
    });

    const sortAt = view.events.findIndex(event => event.seat === 0 && (
      event.kind === 'draw' || event.kind === 'discard' || event.meldIndex !== undefined));
    if (sortAt >= 0) {
      const moves = sortedHand(view).flatMap((tile, index) => {
        const node = hand.children[index];
        const from = take(tile);
        const to = rect(node);
        const x = from.left - to.left, y = from.top - to.top;
        if (Math.abs(x) < .5 && Math.abs(y) < .5) return [];
        return [fx => fx.animate(node, [
          { transform: `translate(${x}px, ${y}px)` },
          { transform: 'translate(0)' },
        ], { duration: 135, delay: index * 4, fill: 'backwards', easing: 'ease-out' })];
      });
      const play = steps[sortAt];
      steps[sortAt] = fx => Promise.all([play(fx), ...moves.map(move => move(fx))]);
    }
    return steps;
  }

  function waitForRiverScroll() {
    // 写入 scrollTop 是落点布局的一部分；其 scroll 事件须在共享效果层启用前送达。
    return new Promise(resolve => {
      const done = () => {
        cancelAnimationFrame(frame);
        document.removeEventListener('visibilitychange', done);
        stopScrollWait = null;
        resolve();
      };
      const frame = requestAnimationFrame(done);
      stopScrollWait = done;
      document.addEventListener('visibilitychange', done);
    });
  }

  async function present(previous, clicked) {
    const view = myView;
    const before = previous && view.events.length ? capture(previous) : null;
    busy = true;
    pressed = null;
    selectTile(null);
    // 重排前把焦点泊在牌桌上，下一次 Tab 进入当前操作，不把旧焦点错配到新牌。
    if (hand.contains(document.activeElement) || controls.contains(document.activeElement)) {
      root.focus({ preventScroll: true });
    }
    if (!view.events.length) {
      render(view);
      complete(view);
      return;
    }
    root.dataset.mahjongMotion = view.events[0].kind;
    const mask = new Set();
    try {
      const scrolled = render(view);
      const layout = scrolled && rect(root);
      const steps = prepareSteps(view, before, clicked, mask);
      for (const node of mask) node.classList.add('mahjong-arriving');
      if (scrolled && !document.hidden) await waitForRiverScroll();
      if (stale()) return;
      const actual = layout && rect(root);
      await ui.motion.run(async fx => {
        const moved = layout && ['left', 'top', 'width', 'height'].some(key => actual[key] !== layout[key]);
        for (const [index, { kind }] of view.events.entries()) {
          if (stale()) return;
          if (kind === 'discard') ui.play('move');
          if (MELD_LABELS[kind]) ui.play('score');
          if (moved || fx.cancelled) continue;
          root.dataset.mahjongMotion = kind;
          await steps[index](fx);
        }
      });
    } finally {
      if (!stale()) {
        for (const node of mask) node.classList.remove('mahjong-arriving');
        delete root.dataset.mahjongMotion;
        complete(view);
      }
    }
  }

  function schedule() {
    if (stale() || timer !== null || myView.phase === 'end' || myView.legal.length) return;
    if (myView.phase === 'discard') {
      const seat = myView.current;
      timer = setTimeout(() => playAi(seat), 180);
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
    if (!stale()) commit(seat, chooseAiAction(match.view(seat), mode));
  }

  function commit(seat, action, clicked) {
    if (stale() || busy || !match.act(seat, action)) return;
    clearTimeout(timer);
    timer = null;
    const previous = myView;
    myView = match.view(0);
    void present(previous, clicked);
  }

  function complete(view) {
    busy = false;
    const draw = view.events.find(event => event.kind === 'draw');
    if (view.events[0]?.kind === 'deal') {
      showWall(view.wallStart, view.wallLeft);
      view.players.forEach((player, seat) => setConcealed(seats[seat], player.concealed));
    } else if (draw) {
      // 尺寸变化、减少动效或切屏取消时，仍以已提交的同一墙端为准。
      showWall(view.wallStart, view.wallLeft);
      setConcealed(seats[draw.seat], view.players[draw.seat].concealed);
    }
    renderInteraction(view);
    const outcome = view.result;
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

  function inputButton(event) {
    const button = event.target.closest?.('button[data-e2e]');
    return button?.parentElement === hand || button?.parentElement === controls ? button : null;
  }

  function onPointerDown(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const button = inputButton(event);
    pressed = !busy && button && !button.disabled ? { button, id: event.pointerId } : null;
  }

  function onPointerCancel(event) {
    if (pressed?.id === event.pointerId) pressed = null;
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') selectTile(null);
    // 原生按钮仍处理 Enter / 空格，但长按不是第二次确认。
    if (event.repeat && (event.key === 'Enter' || event.key === ' ') && inputButton(event)) event.preventDefault();
  }

  function onClick(event) {
    const button = inputButton(event);
    if (stale() || busy) return;
    if (!button) {
      selectTile(null);
      return;
    }
    const startPress = pressed;
    pressed = null;
    if (button.disabled) return;
    // 指针按下与激活必须属于同一个已解锁槽位；键盘等原生激活不需要指针记录。
    if ((event.pointerType || event.detail) && (startPress?.button !== button ||
      (event.pointerId !== undefined && startPress.id !== event.pointerId))) return;
    const { e2e, action, tile, start } = button.dataset;
    if (e2e === 'discard') {
      if (selected !== button) {
        selectTile(button);
        return;
      }
    } else if (event.detail > 1) {
      // 单次即提交的响应不接第二击，补摸后选项移位也不会把双击打到下一组。
      return;
    }
    commit(0, {
      kind: e2e === 'discard' ? 'discard' : action,
      tile: tile === undefined ? undefined : Number(tile),
      start: start === undefined ? undefined : Number(start),
    }, e2e === 'discard' ? button : null);
  }

  root.addEventListener('click', onClick);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointercancel', onPointerCancel);
  document.addEventListener('keydown', onKeyDown);
  ui.play('deal');
  void present(null);
  return () => {
    disposed = true;
    clearTimeout(timer);
    stopScrollWait?.();
    ui.motion.cancel();
    document.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('click', onClick);
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('pointercancel', onPointerCancel);
    root.remove();
  };
}
