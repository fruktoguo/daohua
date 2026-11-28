export const MAX_ZOOM = 3.2;
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const centerOf = ({ width, height }) => [width / 2, height / 2];
const pin = (offset, span, extent) => span <= extent ? (extent - span) / 2 : clamp(offset, extent - span, 0);

export const worldAt = ({ side, zoom, x, y }, [px, py]) =>
  [(px - x) * 100 / (side * zoom), (py - y) * 100 / (side * zoom)];
export const localDelta = ([x, y], [fromX, fromY], side) =>
  [(x - fromX) * side / 100, (y - fromY) * side / 100];

function frameView(width, height, zoom, world, at) {
  const side = Math.min(width, height);
  const span = side * zoom;
  return {
    side, width, height, zoom,
    x: pin(at[0] - world[0] * span / 100, span, width),
    y: pin(at[1] - world[1] * span / 100, span, height),
  };
}

export function fitView(width, height, previous) {
  const world = previous ? worldAt(previous, centerOf(previous)) : [50, 50];
  return frameView(width, height, previous?.zoom ?? 1, world, [width / 2, height / 2]);
}

// 锚点先用旧镜头反投影，再落到新镜头；只有碰到边界时才让它脱离指针。
export function zoomAt(view, zoom, from, to = from) {
  return frameView(view.width, view.height, clamp(zoom, 1, MAX_ZOOM), worldAt(view, from), to);
}

export function revealPoint(view, world) {
  const [px, py] = localDelta(world, [0, 0], view.side * view.zoom);
  const origin = [view.x + px, view.y + py];
  const meet = (value, extent) => value < 0 ? 8 : value >= extent ? extent - 8 : value;
  return frameView(view.width, view.height, view.zoom, world, [
    meet(origin[0], view.width), meet(origin[1], view.height),
  ]);
}

const midpoint = ([a, b = a]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const separation = ([a, b]) => b ? Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) : 1;

export function mountCamera(viewport, map, controls, { changing, beginGesture }) {
  const doc = viewport.ownerDocument;
  const win = doc.defaultView;
  const events = new AbortController();
  const { signal } = events;
  const [plus, home, minus] = controls.children;
  const pointers = new Map();
  let view;
  let gesture;
  let dragging = false;
  let suppressClick = false;

  function present(next) {
    if (view && next.width === view.width && next.height === view.height
      && next.zoom === view.zoom && Math.abs(next.x - view.x) < .001 && Math.abs(next.y - view.y) < .001) return;
    if (view) changing();
    if (view?.side !== next.side) map.style.setProperty('--monopoly-map-size', `${next.side}px`);
    if (view?.zoom !== next.zoom) {
      viewport.toggleAttribute('data-zoomed', next.zoom > 1);
      home.textContent = `${Math.round(100 * next.zoom)}%`;
      // aria-disabled 不移走正在用键盘连续放大／缩小的焦点。
      plus.setAttribute('aria-disabled', String(next.zoom === MAX_ZOOM));
      minus.setAttribute('aria-disabled', String(next.zoom === 1));
    }
    view = next;
    map.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  }

  function finishGesture() {
    const ids = [...pointers.keys()];
    pointers.clear();
    gesture = undefined;
    dragging = false;
    viewport.removeAttribute('data-gesturing');
    for (const id of ids) if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id);
  }

  function measure({ width, height }) {
    if (!width || !height) {
      finishGesture();
      if (view) changing();
      return;
    }
    if (view?.width === width && view.height === height) return;
    finishGesture();
    present(fitView(width, height, view));
  }

  const watch = new win.ResizeObserver(([{ contentRect }]) => measure(contentRect));
  watch.observe(viewport);
  measure(viewport.getBoundingClientRect());

  function rebase() {
    const { left, top } = viewport.getBoundingClientRect();
    const origin = [left, top];
    const points = [...pointers.values()];
    const middle = midpoint(points);
    gesture = { view, origin, from: [middle[0] - left, middle[1] - top], distance: separation(points) };
  }

  function captureGesture() {
    dragging = true;
    suppressClick = true;
    viewport.setAttribute('data-gesturing', '');
    beginGesture();
    for (const id of pointers.keys()) viewport.setPointerCapture(id);
  }

  viewport.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !view || (pointers.size && event.pointerType !== 'touch')) return;
    if (!pointers.size) suppressClick = false;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    rebase();
    if (pointers.size === 2 && !dragging) captureGesture();
    else if (dragging) viewport.setPointerCapture(event.pointerId);
  }, { signal });

  doc.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    if (!(event.buttons & 1)) { release(event); return; }
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    const current = [...pointers.values()];
    const [cx, cy] = midpoint(current);
    const { view: initial, from, origin: [left, top], distance } = gesture;
    const to = [cx - left, cy - top];
    if (!dragging && Math.hypot(to[0] - from[0], to[1] - from[1]) < 6) return;
    if (!dragging) captureGesture();
    present(zoomAt(initial, initial.zoom * separation(current) / distance, from, to));
  }, { signal });

  function release(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) rebase();
    else finishGesture();
  }

  doc.addEventListener('pointerup', release, { signal });
  doc.addEventListener('pointercancel', release, { signal });
  viewport.addEventListener('lostpointercapture', event => {
    // 双指接管时，原按钮的隐式触屏捕获也会冒泡报「失去捕获」。
    if (event.target === viewport) release(event);
  }, { signal });
  viewport.addEventListener('click', event => {
    if (event.detail !== 0 && suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { signal, capture: true });

  win.addEventListener('blur', finishGesture, { signal });
  doc.addEventListener('visibilitychange', finishGesture, { signal });
  doc.addEventListener('fullscreenchange', finishGesture, { signal });
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && pointers.size) {
      suppressClick = true;
      finishGesture();
    }
  }, { signal, capture: true });

  viewport.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || !event.deltaY || !view) return;
    event.preventDefault();
    if (pointers.size) return;
    const { left, top } = viewport.getBoundingClientRect();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.height : 1);
    present(zoomAt(view, view.zoom * Math.exp(-clamp(delta, -240, 240) * .002),
      [event.clientX - left, event.clientY - top]));
  }, { signal, passive: false });

  const zoomCenter = factor => {
    if (!view) return;
    finishGesture();
    present(zoomAt(view, view.zoom * factor, centerOf(view)));
  };
  plus.addEventListener('click', () => zoomCenter(1.4), { signal });
  minus.addEventListener('click', () => zoomCenter(1 / 1.4), { signal });
  home.addEventListener('click', () => {
    if (!view) return;
    finishGesture();
    present(fitView(view.width, view.height));
  }, { signal });

  return {
    get gesturing() { return dragging; },
    reveal(world) { if (view && !pointers.size) present(revealPoint(view, world)); },
    frame() {
      const box = viewport.getBoundingClientRect();
      const { x, y, side, zoom } = view;
      const size = side * zoom / 100;
      return {
        side,
        screen: ([wx, wy]) => [box.left + x + wx * size, box.top + y + wy * size],
        visible: ([px, py]) => px >= box.left && px <= box.right && py >= box.top && py <= box.bottom,
      };
    },
    dispose() {
      finishGesture();
      events.abort();
      watch.disconnect();
    },
  };
}
