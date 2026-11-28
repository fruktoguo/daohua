export const GOLD = '#f4d78b', INCOME = '#75e9ba', EXPENSE = '#f59580', EVENT = '#d3b0ff';
export const signedCash = value => value > 0 ? `+${value}` : `−${-value}`;

/** 用裁决的实付额制作回执，不根据标价、欠款或最终余额倒推单笔金额。 */
export function settlementCue(effect, tile, seatName) {
  const { type, seat } = effect;
  const income = type === 'start' || type === 'facility' || (type === 'event' && effect.delta > 0);
  const amount = effect.paid ?? effect.amount ?? effect.delta;
  const delta = income || amount === 0 ? amount : -amount;
  const creditor = type === 'rent' ? effect.creditor : null;
  let caption = `${seatName(seat)} · ${tile.name}`;
  let title, mark, before, label, color;
  switch (type) {
    case 'buy':
      [title, mark, before, label, color] = ['地契成交', '契', '支付地价', `购入${tile.name}`, GOLD];
      break;
    case 'upgrade':
      [title, mark, before, label, color] = ['营造落成', '筑', '营造中', `${tile.name}升至${effect.level}级`, GOLD];
      caption += ` · ${effect.level}级`;
      break;
    case 'tax':
      [title, mark, label, color] = ['缴费', '税', tile.name, EXPENSE];
      break;
    case 'rent':
      [title, mark, color] = ['付租', '租', EXPENSE];
      label = `租 ${seatName(seat)}→${seatName(creditor)}`;
      caption = `${tile.name} · ${seatName(seat)} → ${seatName(creditor)}`;
      break;
    case 'start':
      [title, mark, label, color] = ['起点奖励', '起', '起点', GOLD];
      break;
    case 'facility':
      [title, mark, label, color] = tile.kind === 'bank'
        ? ['钱庄补助', '银', '钱庄', INCOME] : ['商会分红', '商', '商会', INCOME];
      break;
    case 'event':
      [title, mark, before, label, color] = [effect.name, income ? '吉' : '劫', '抽取机缘', effect.name, EVENT];
      caption = seatName(seat);
      break;
    default:
      throw new RangeError(`没有收支表现：${type}`);
  }
  const result = amount ? signedCash(delta) : income ? '无补助' : '未支付';
  return { type, title, mark, before, caption, color, delta, amount, income, creditor, label, result };
}

const intersection = (a, b) => ({
  left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
});
const inside = ([x, y], b, gap = 0) =>
  x >= b.left + gap && y >= b.top + gap && x <= b.right - gap && y <= b.bottom - gap;

export function mountEventScene(field, viewport) {
  const doc = field.ownerDocument;
  const layer = doc.createElement('div');
  layer.className = 'monopoly-event-layer';
  layer.setAttribute('aria-hidden', 'true');
  field.append(layer);

  function measure() {
    const host = field.getBoundingClientRect();
    const screen = intersection(host, { left: 0, top: 0, right: doc.documentElement.clientWidth, bottom: doc.documentElement.clientHeight });
    const board = intersection(viewport.getBoundingClientRect(), screen);
    return { host, screen, board, visible: point => inside(point, screen) };
  }

  function receipt(fx, frame, cue, point, duration, money = '') {
    const { host, screen, board } = frame;
    const lane = board.right - board.left >= 176 && board.bottom - board.top >= 96 ? board : screen;
    const edge = point?.[1] < (lane.top + lane.bottom) / 2 ? 'bottom' : 'top';
    const slip = doc.createElement('div');
    slip.className = 'monopoly-receipt';
    slip.dataset.event = cue.type;
    slip.style.setProperty('--monopoly-event-ink', cue.color);
    slip.style.left = `${(lane.left + lane.right) / 2 - host.left}px`;
    slip.style.maxInlineSize = `${lane.right - lane.left - 16}px`;
    if (edge === 'top') slip.style.top = `${lane.top - host.top + 8}px`;
    else slip.style.bottom = `${host.bottom - lane.bottom + 8}px`;
    slip.innerHTML = `<i class="monopoly-receipt-icon"></i><span class="monopoly-receipt-copy"><b></b><small></small></span><strong></strong>`;
    const [icon, copy, value] = slip.children;
    const [title, caption] = copy.children;
    caption.textContent = cue.caption;
    const write = (name, mark, result) => {
      icon.textContent = mark;
      title.textContent = name;
      value.textContent = result;
      value.hidden = !result;
      value.dataset.change = result.startsWith('+') ? 'credit' : result.startsWith('−') ? 'debit' : '';
    };
    write(cue.title, cue.mark, money);
    layer.append(slip);
    const motion = fx.animate(slip, [
      { opacity: 0, transform: 'translate(-50%, 3px) scale(.94)' },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: .18 },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: .86 },
      { opacity: 0, transform: 'translate(-50%, -2px) scale(.985)' },
    ], { duration, easing: 'linear' });
    return { motion, write, remove: () => slip.remove() };
  }

  function fitsWallet(frame, { badge, cash }, delta) {
    const box = badge.getBoundingClientRect();
    const ledger = cash.parentElement.getBoundingClientRect();
    return inside([box.left, box.top], frame.screen) && inside([box.right, box.bottom], frame.screen)
      && box.right - ledger.right >= 15 + signedCash(delta).length * 7;
  }

  async function wallet(fx, { badge }, delta, duration) {
    const pip = doc.createElement('b');
    pip.className = 'monopoly-wallet-delta';
    pip.dataset.change = delta > 0 ? 'credit' : 'debit';
    pip.textContent = signedCash(delta);
    badge.append(pip);
    try {
      await fx.animate(pip, [
        { transform: 'translateY(calc(-50% + 3px)) scale(.83)', opacity: 0 },
        { transform: 'translateY(-50%) scale(1.06)', opacity: 1, offset: .20 },
        { transform: 'translateY(-50%) scale(1)', opacity: 1, offset: .80 },
        { transform: 'translateY(calc(-50% - 3px)) scale(.95)', opacity: 0 },
      ], { duration });
    } finally {
      pip.remove();
    }
  }

  async function seal(fx, { host, screen }, point, { mark, type, color }, duration) {
    // 边缘仍指向真实锚点；空间不足时保留地界反馈，不把印章挪到别的地。
    const [x, y] = point;
    const size = Math.min(38, 2 * Math.min(x - screen.left, screen.right - x, y - screen.top, screen.bottom - y) - 4);
    if (size < 19) return;
    const stamp = doc.createElement('i');
    stamp.className = 'monopoly-settlement-seal';
    stamp.dataset.event = type;
    stamp.textContent = mark;
    stamp.style.cssText = `left:${x - host.left}px;top:${y - host.top}px;--seal-size:${size}px;color:${color}`;
    layer.append(stamp);
    try {
      await fx.animate(stamp, [
        { transform: 'translate(-50%, -62%) rotate(-21deg) scale(1.65)', opacity: 0 },
        { transform: 'translate(-50%, -50%) rotate(-9deg) scale(.88)', opacity: 1, offset: .27 },
        { transform: 'translate(-50%, -50%) rotate(-9deg) scale(1)', opacity: 1, offset: .70 },
        { transform: 'translate(-50%, -50%) rotate(-9deg) scale(1.08)', opacity: 0 },
      ], { duration });
    } finally {
      stamp.remove();
    }
  }

  return { measure, receipt, fitsWallet, wallet, seal, dispose: () => layer.remove() };
}
