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

function sortedHand({ hand, drawn }) {
  const sorted = hand.slice().sort((a, b) => a - b);
  if (drawn !== null) sorted.splice(sorted.lastIndexOf(drawn), 1);
  return sorted;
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
  const center = root.querySelector('.mahjong-center');
  const wallMark = root.querySelector('.mahjong-wall i');
  const wall = root.querySelector('.mahjong-wall b');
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
  const stale = () => disposed || ui.motion.disposed;

  function setConcealed(slot, count) {
    const text = `${count}`;
    if (slot.count.textContent === text) return;
    slot.count.textContent = text;
    slot.concealed.setAttribute('aria-label', `${text}张暗牌`);
  }

  function revealDraw(view, seat) {
    wall.textContent = view.wallLeft;
    setConcealed(seats[seat], view.players[seat].concealed);
  }

  function render(view) {
    const { phase, current, drawn, last } = view;
    // 同一批最多一次摸牌；先显示这张牌仍在墙内时的公开张数，再随落点推进。
    const drawingSeat = view.events.find(event => event.kind === 'draw')?.seat;
    const latest = last ? `${last.seat}:${last.index}:${last.tile}` : '';
    const previousScroll = rivers.map(({ tiles }) => tiles.scrollTop);
    for (const [seat, player] of view.players.entries()) {
      const slot = seats[seat];
      setConcealed(slot, player.concealed - Number(seat === drawingSeat));
      updateMarkup(slot.melds, player.melds.map(meld =>
        `<div class="mahjong-meld" title="${MELD_LABELS[meld.kind]}" aria-label="${MELD_LABELS[meld.kind]}">${meld.tiles.map((tile, index) =>
          tileFace(tile, meld.source !== undefined && index === meld.tiles.indexOf(meld.taken) ? 'mahjong-tile--called' : ''),
        ).join('')}</div>`,
      ).join(''));
      const river = rivers[seat];
      updateMarkup(river.tiles, player.river.map((tile, index) => tileFace(tile,
        last?.seat === seat && last.index === index ? 'mahjong-tile--latest' : '',
      )).join(''));
    }
    wall.textContent = view.wallLeft + Number(drawingSeat !== undefined);
    pending.hidden = phase !== 'claim';
    updateMarkup(pending, phase === 'claim' ? `<b>${WINDS[last.seat]}出</b>${tileFace(last.tile)}` : '');
    const playable = phase === 'discard' && current === 0;
    updateMarkup(hand, sortedHand(view).map(tile => handTile(tile, false, playable)).join('') +
      (drawn === null ? '' : handTile(drawn, true, playable)));
    const choices = actionButtons(view);
    updateMarkup(controls, choices);
    controls.hidden = !choices;
    if (last && latest !== lastVisible) {
      const { tiles } = rivers[last.seat];
      tiles.scrollTop = tiles.scrollHeight;
    }
    lastVisible = latest;
    return rivers.some(({ tiles }, seat) => tiles.scrollTop !== previousScroll[seat]);
  }

  function announce(view) {
    const { phase, current, legal, last, result } = view;
    const responding = phase === 'claim' && legal.length > 0;
    const active = result?.winner ?? (result ? null : (phase === 'claim' ? last.seat : current));
    for (const [seat, slot] of seats.entries()) {
      slot.node.classList.toggle('mahjong-seat--active', seat === active || seat === 0 && responding);
      rivers[seat].node.classList.toggle('mahjong-river--active', seat === active);
    }
    const text = result?.kind === 'draw' ? '流局'
      : result ? `${nameOf(result.winner)}${describesWin(result)}`
        : phase === 'claim' ? (responding ? `回应${nameOf(last.seat)}` : '等待回应')
          : `${nameOf(current)}出牌`;
    if (text !== lastStatus) ui.setStatus(text);
    lastStatus = text;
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
    const wallBox = rect(wallMark);
    const steps = view.events.map(({ kind, seat, riverIndex, meldIndex }) => {
      // 先遮住已提交的落点，让同批后续事件也只在各自落地时出现。
      function land(face, from, node, options, flip = false) {
        mask.add(node);
        const to = rect(node);
        return async fx => {
          await fx.fly(flightTile(kind, face), from, to, options);
          if (fx.cancelled) return;
          node.classList.remove('mahjong-arriving');
          if (flip) await flipTile(fx, node);
        };
      }
      if (kind === 'deal') {
        const tiles = Array.from(hand.children, (node, index) => land(null, wallBox, node, {
          duration: 230, delay: index * 16, lift: 17 + index % 3 * 5, tilt: index % 2 ? 9 : -9,
        }, true));
        const others = seats.slice(1).map((slot, index) => async fx => {
          await fx.fly(flightTile(kind, null), wallBox, rect(slot.mark), {
            duration: 240, delay: 28 + index * 49, lift: 24, toScale: 1.45,
          });
          await pulse(fx, slot.concealed, 125);
        });
        return fx => Promise.all([...tiles, ...others].map(play => play(fx)));
      }
      if (kind === 'draw') {
        const drawn = seat === 0 && land(null, wallBox, hand.lastElementChild, { duration: 195, lift: 24, tilt: -9 }, true);
        return async fx => {
          if (drawn) {
            await drawn(fx);
            if (!fx.cancelled) revealDraw(view, seat);
            return;
          }
          const slot = seats[seat];
          const mark = rect(slot.mark);
          await fx.fly(flightTile(kind, null), wallBox, mark, { duration: 190, lift: 28, tilt: 10, toScale: 1.55 });
          if (fx.cancelled) return;
          revealDraw(view, seat);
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
          fx.burst(wallBox, { color: CELADON, count: 2, radius: 48, duration: 300 }),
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
    if (!view.events.length) {
      render(view);
      complete(view);
      return;
    }
    const before = previous && capture(previous);
    busy = hand.inert = controls.inert = true;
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
        busy = hand.inert = controls.inert = false;
        complete(view);
      }
    }
  }

  function schedule() {
    if (stale() || myView.phase === 'end' || myView.legal.length) return;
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
    const draw = view.events.find(event => event.kind === 'draw');
    if (draw) revealDraw(view, draw.seat);
    announce(view);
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

  function onClick(event) {
    const button = event.target.closest('button[data-e2e]');
    if (!button) return;
    const { e2e, action, tile, start } = button.dataset;
    commit(0, {
      kind: e2e === 'discard' ? 'discard' : action,
      tile: tile === undefined ? undefined : Number(tile),
      start: start === undefined ? undefined : Number(start),
    }, e2e === 'discard' ? button : null);
  }

  root.addEventListener('click', onClick);
  announce(myView);
  ui.play('deal');
  void present(null);
  return () => {
    disposed = true;
    clearTimeout(timer);
    stopScrollWait?.();
    ui.motion.cancel();
    root.removeEventListener('click', onClick);
    root.remove();
  };
}
