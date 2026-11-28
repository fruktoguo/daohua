import { clamp } from './camera.mjs';

export function mountMapInfo(field, viewport, infoFor, reveal) {
  const doc = field.ownerDocument;
  const win = doc.defaultView;
  const events = new AbortController();
  const { signal } = events;
  const card = doc.createElement('aside');
  card.className = 'monopoly-info';
  card.id = 'monopoly-map-info';
  card.setAttribute('role', 'tooltip');
  card.hidden = true;
  card.innerHTML = `<header><strong></strong><span class="monopoly-info-badge"></span></header><small></small><dl></dl>`;
  const title = card.querySelector('strong');
  const badge = card.querySelector('.monopoly-info-badge');
  const subtitle = card.querySelector('small');
  const stats = card.querySelector('dl');
  field.append(card);

  let active;
  let source;
  let dismissed;
  let pending;
  let openTimer;
  let closeTimer;
  let bounds;
  const itemAt = target => viewport.contains(target) ? target.closest('[data-map-info]') : null;

  function clearPending() {
    win.clearTimeout(openTimer);
    pending = undefined;
  }

  function keepOpen() {
    win.clearTimeout(closeTimer);
    closeTimer = undefined;
  }

  function closeCard() {
    keepOpen();
    active?.removeAttribute('aria-describedby');
    active = source = bounds = undefined;
    card.hidden = true;
  }

  function hide() {
    clearPending();
    closeCard();
  }

  function update() {
    if (!active) return;
    const { name, kind, tone, nearby, rows } = infoFor(active);
    title.textContent = name;
    badge.textContent = kind;
    badge.style.setProperty('--info-tone', tone);
    subtitle.hidden = !nearby;
    subtitle.textContent = nearby ?? '';
    stats.replaceChildren(...rows.map(([key, value]) => {
      const entry = doc.createElement('div'), term = doc.createElement('dt'), data = doc.createElement('dd');
      term.textContent = key;
      data.textContent = value;
      entry.append(term, data);
      return entry;
    }));
    stats.hidden = !rows.length;

    const host = field.getBoundingClientRect();
    const port = viewport.getBoundingClientRect();
    const anchor = active.getBoundingClientRect();
    const left = Math.max(0, host.left), top = Math.max(0, host.top);
    const right = Math.min(doc.documentElement.clientWidth, host.right);
    const bottom = Math.min(doc.documentElement.clientHeight, host.bottom);
    const a = {
      left: Math.max(anchor.left, port.left, left), top: Math.max(anchor.top, port.top, top),
      right: Math.min(anchor.right, port.right, right), bottom: Math.min(anchor.bottom, port.bottom, bottom),
    };
    if (a.left >= a.right || a.top >= a.bottom) { hide(); return; }
    const gap = 7;
    card.style.maxInlineSize = `${right - left - 2 * gap}px`;
    card.hidden = false;
    const { offsetWidth: width, offsetHeight: height } = card;
    let x = a.right + gap, y = (a.top + a.bottom - height) / 2;
    if (x + width + gap > right) x = a.left - width - gap;
    if (x < left + gap) {
      x = (a.left + a.right - width) / 2;
      y = bottom - a.bottom >= a.top - top ? a.bottom + gap : a.top - height - gap;
    }
    x = clamp(x, left + gap, right - width - gap);
    y = clamp(y, top + gap, bottom - height - gap);
    card.style.left = `${x - host.left}px`;
    card.style.top = `${y - host.top}px`;
    bounds = [x, y, x + width, y + height];
  }

  function show(node, via) {
    hide();
    dismissed = undefined;
    active = node;
    source = via;
    active.setAttribute('aria-describedby', card.id);
    update();
  }

  doc.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || event.buttons || viewport.hasAttribute('data-gesturing')) return;
    const node = itemAt(event.target);
    const inCard = bounds && event.clientX >= bounds[0] && event.clientX <= bounds[2]
      && event.clientY >= bounds[1] && event.clientY <= bounds[3];
    if (source === 'focus' && (!node || node === active || inCard)) {
      clearPending();
      return;
    }
    // 卡面不接收事件；仍按实际坐标延续悬停，不吞下方按钮的真实点击。
    if (source === 'hover' && (inCard || node === active)) {
      clearPending();
      keepOpen();
      return;
    }
    if (source === 'hover') closeTimer ??= win.setTimeout(closeCard, 135);
    if (node !== dismissed) dismissed = undefined;
    if (node === pending) return;
    clearPending();
    if (node && node !== dismissed) {
      pending = node;
      openTimer = win.setTimeout(() => show(node, 'hover'), 95);
    }
  }, { signal });
  doc.addEventListener('pointerout', event => {
    if (event.relatedTarget) return;
    clearPending();
    if (source === 'hover') closeCard();
  }, { signal });

  viewport.addEventListener('focusin', event => {
    const node = itemAt(event.target);
    if (!node?.matches(':focus-visible')) return;
    reveal(node);
    show(node, 'focus');
  }, { signal });
  viewport.addEventListener('focusout', event => { if (source === 'focus' && event.target === active) hide(); }, { signal });
  viewport.addEventListener('click', event => {
    const node = itemAt(event.target);
    if (!node) return;
    if (event.pointerType === 'touch' || event.pointerType === 'pen' || (event.detail > 0 && node.dataset.feature)) {
      if (active === node && source === 'tap') hide();
      else show(node, 'tap');
    } else if (event.detail === 0 && node === doc.activeElement) show(node, 'focus');
  }, { signal });

  doc.addEventListener('pointerdown', event => {
    if (itemAt(event.target) !== active) hide();
  }, { signal, capture: true });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !active) return;
    dismissed = active;
    hide();
    // 页内最大化也使用 Escape：先关当前卡，再交给外壳还原。
    event.stopPropagation();
  }, { signal, capture: true });
  doc.addEventListener('scroll', hide, { signal, capture: true });
  doc.addEventListener('fullscreenchange', hide, { signal });
  doc.addEventListener('visibilitychange', hide, { signal });
  win.addEventListener('resize', hide, { signal });
  win.addEventListener('blur', hide, { signal });

  return { update, hide, dispose() { hide(); events.abort(); card.remove(); } };
}
