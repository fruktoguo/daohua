import { pointList } from './terrain.mjs';

const roof = `<path fill="currentColor" d="M1 11c6-1 9-4 11-8h12c3 5 7 7 13 8l-2 4H3Z"/>
  <path fill="none" stroke="#f7dfad" stroke-opacity=".76" d="M4 11h28M13 5l-3 6m8-6v6m5-6 3 6"/>`;
const foot = '<path fill="#192c25" d="M0 28h38l-2 3H2Z"/><path fill="#b7a47d" d="M4 27h30v2H4Z"/>';
const hall = `<path fill="#d1b789" d="M6 13h25v14H6Z"/><path fill="#a47755" d="M25 13h6v14h-6Z"/>
  <path fill="#354138" d="M9 17h4v6H9Zm7 0h6v10h-6Zm11 0h2v6h-2Z"/>${roof}`;
const shop = `<path fill="#d7b68a" d="M5 14h29v13H5Z"/><path fill="#43382b" d="M9 19h9v8H9Zm13 0h8v6h-8Z"/>
  <path fill="currentColor" d="M5 10h28l4 8H1Z"/><path fill="#f6d9a3" d="M9 10h3l-2 8H6Zm8 0h3v8h-4Zm8 0h3l2 8h-4Zm7 0h1l4 8h-3Z"/>
  <path fill="#e9b660" d="M21 24h10v3H21Zm-7-1h3v4h-3Z"/>`;
const upper = `<g transform="translate(6 -1) scale(.69)"><path fill="#caac79" d="M9 11h21v12H9Z"/>
  <path fill="#36483a" d="M13 15h3v5h-3Zm7 0h4v5h-4Z"/>${roof}</g>`;
const wings = `<path fill="#a68965" d="M1 21h7v6H1Zm29 0h7v6h-7Z"/>
  <path fill="currentColor" d="M0 21l2-4h6l2 4Zm28 0 2-4h6l2 4Z"/>
  <path fill="#f6dfad" d="M2 23h4v2H2Zm30 0h4v2h-4Z"/>`;
const tower = `<g transform="translate(3 1) scale(.84)"><path fill="#ab8d69" d="M7 19h24v13H7Z"/>
  <path fill="#374638" d="M11 23h4v5h-4Zm7 0h4v9h-4Zm7 0h3v5h-3Z"/>
  <g transform="translate(0 8)">${roof}</g></g>${upper}`;
const plaza = `<path fill="#bda872" d="M4 13h30v14H4Z"/><path fill="#465745" d="M6 17h26v9H6Z"/>
  <path fill="#ead0a0" d="M7 15h3v12H7Zm7 0h3v12h-3Zm7 0h3v12h-3Zm7 0h3v12h-3Z"/>${roof}`;
const tileKinds = ['shop', 'hall', 'shop', 'plaza', 'tower', 'hall', 'tower', 'plaza', 'shop', 'tower'];
const properties = { shop, hall, tower, plaza };

const gate = `<path fill="#bca67c" d="M6 12h5v16H6Zm21 0h5v16h-5Z"/>
  <path fill="#634c3b" d="M4 14h9v4H4Zm21 0h9v4h-9Z"/><path fill="#d6be8a" d="M9 13h20v6H9Z"/>${roof}`;
const facilities = {
  start: `${gate}<path fill="#f7d883" d="M10 3l9-3 9 3-9 3ZM16 23l3-3 3 3-3 3Z"/>`,
  tax: `${gate}<path fill="#ec9a75" d="M16 14h6v11h-6Z"/><path fill="#593c35" d="M17 19h4v2h-4Z"/>`,
  rest: `${roof}<path fill="#d3b384" d="M8 15h2v12H8Zm20 0h2v12h-2ZM11 22h16v2H11Z"/><path fill="#81c5a0" d="M16 16h6l-2 4h-2Z"/>`,
  event: `<path fill="#9367a3" d="M19 3l11 7v11l-11 6-11-6V10Z"/><path fill="#cbacd8" d="M19 4l9 7-9 14-9-14Z"/>
    <path fill="#fff3bd" d="M19 6l2 7 7 2-7 2-2 7-2-7-7-2 7-2Z"/>`,
  guild: `${plaza}<path fill="#b47946" d="M11 18h16v7H11Z"/><path fill="#f8d58a" d="M13 20h12v2H13Z"/>`,
  bank: `${hall}<g fill="#f4cc70" stroke="#684a2c"><circle cx="19" cy="20" r="7"/><path fill="#a66c39" d="m19 17 3 3-3 3-3-3Z"/></g>`,
  inn: `${hall}<path fill="#eec279" d="M28 13h4v8h-4Zm-14 2h3v3h-3Z"/>`,
};
const spire = `<path fill="#ba925e" d="M14 4h10v5H14Z"/><path fill="#f6d595" d="M11 5c4-1 5-3 8-5 3 2 4 4 8 5Z"/>`;

/** 地契状态决定楼形；所有图形随试玩页内嵌，不按贴图名称发起请求。 */
export function buildingArt(tile, level) {
  const property = tile.kind === 'property';
  const kind = property ? tileKinds[tile.group] : tile.art ?? tile.kind;
  let art = property ? properties[kind] : facilities[kind];
  if (property && level > 0) {
    // 第一阶扩出两翼，第二阶加高正楼；楼形与真实已提交的升级级别一致。
    art = `${art}${wings}${level === 2 ? (kind === 'tower' ? spire : upper) : ''}`;
  }
  return `<svg class="monopoly-building" viewBox="0 0 38 32" data-building="${kind}" aria-hidden="true">${foot}${art}</svg>`;
}

const ribbon = (river, scale, shift = () => 0) => pointList([
  ...river.map(([x, y, width]) => [x + shift(x, y) - width * scale, y]),
  ...river.slice().reverse().map(([x, y, width]) => [x + shift(x, y) + width * scale, y]),
]);

const spread = (points, [x, y], by) => pointList(points.map(([px, py]) => [x + (px - x) * by, y + (py - y) * by]));
const cloud = (x, y, width, length) => `<g transform="translate(${x} ${y}) scale(${width} ${length})">
    <path d="M-10 .8q2-.9 4-1.15C-4-2.5-2-1.7-1-1.05q1.9-1.2 3.2.1Q5-1.4 7.3.12l3.8.87Q7.3 1.9 4 1.34
      .6 1.9-2.5 1.32-5 1.83-10 .8Z" fill="url(#monopoly-cloud-light)"/>
    <path d="M-9.1 .92q3.3-.73 6.7-.38.92-.25 2.3-.12 1.5-.54 3.1-.42 2.1-.32 6.7.87" fill="none"
      stroke="url(#monopoly-cloud-light)" stroke-width=".24"/>
  </g>`;
const landmarksIcons = {
  lake: 'M2 6q3-2.6 6 0t6 0M2 10q3-2.6 6 0t6 0',
  river: 'M5 2c8 2 8 4 3 6s-5 4 2 6',
  peak: 'm1.5 12 5.1-8 2.5 4 1.6-2.1 3.8 6.1Z M4.6 7.1l2 1.2 1.3-1',
  cloud: 'M3.7 11.5h8.7a2.3 2.3 0 0 0 .1-4.6 3.7 3.7 0 0 0-7-.5 2.6 2.6 0 1 0-1.8 5.1Z',
};

export function landmarkArt(kind) {
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${landmarksIcons[kind]}" fill="none"
    stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

export function terrainArt({ roads, scenery: { hills, river, lake, lakeCenter, peaks, trees, bridges } }) {
  const causeway = [...roads.values()].map(points => `M${pointList(points)}`).join(' ');
  const hillTones = ['#354c3c', '#415842', '#2a493d', '#345640', '#293f38', '#3c4b3c'];
  const relief = hills.map((rings, index) => `<g stroke-linejoin="round">
    ${rings.map((ring, level) => `<polygon points="${pointList(ring)}" fill="${level % 2 ? '#a9b37b' : hillTones[index]}"
      fill-opacity="${level === 0 ? .64 : level % 2 ? .055 : .18}" stroke="${level > 2 ? '#a0a47a' : '#7b9a73'}"
      stroke-opacity="${.17 + .028 * level}" stroke-width=".17"/>`).join('')}
  </g>`).join('');
  const ridges = peaks.map(({ rim, face, fold }) => `<g stroke-linejoin="round">
    <polygon points="${pointList(rim)}" fill="url(#monopoly-rock-shadow)" stroke="#465849" stroke-width=".24"/>
    <polygon points="${pointList(face)}" fill="url(#monopoly-rock-light)"/>
    <polyline points="${pointList([rim[2], rim[3], rim[4], rim[5], ...fold])}"
      fill="none" stroke="url(#monopoly-ridge-light)" stroke-width=".24" stroke-linecap="round"/>
    <path d="M${pointList([rim[5], rim[7], rim[8], fold[1], fold[0]])}" fill="#283e3d" opacity=".24"/>
  </g>`).join('');
  const woodland = trees.map(([x, y, size]) => `<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${size.toFixed(2)})">
    <path d="M-1.24.7L-.5-.6h-.46L0-2.3.96-.6H.5L1.24.7Z" fill="#17372d"/>
    <path d="M0-2.3v3.08M-.45.05l.45-.47.49.47" stroke="#83a476" stroke-opacity=".7" stroke-width=".18" fill="none"/>
  </g>`).join('');
  const crossings = bridges.map(({ x, y, angle, width }) => `<g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${angle.toFixed(1)})">
    <path d="M${-width / 2} -1H${width / 2}v2H${-width / 2}Z" fill="#a48e62" stroke="#26392e" stroke-width=".22"/>
    <path d="M${-width / 2} -.87H${width / 2}M${-width / 2} .87H${width / 2}" stroke="#d7be88" stroke-width=".21"/>
    <path d="M${-width / 2} 0H${width / 2}" stroke="#5a533e" stroke-dasharray=".22 .38" stroke-width="1.53"/>
  </g>`).join('');
  const fall = river.filter(([, y]) => y >= 31 && y <= 38);
  const waterfall = [-.54, -.19, .11, .42].map(offset =>
    `<polyline points="${pointList(fall.map(([x, y, width]) => [x + width * offset, y]))}"/>`).join('');
  const mist = `<g class="monopoly-mist">
    <g class="monopoly-cloud-drift">${cloud(59.6, 23.8, 1.22, 1.45)}${cloud(63.6, 27.4, 1.04, 1.05)}${cloud(22.3, 32.4, .77, 1.03)}</g>
    <g class="monopoly-cloud-drift monopoly-cloud-far">${cloud(55.5, 19.2, .69, .9)}${cloud(79.4, 53.8, 1.09, 1.18)}
      ${cloud(72, 61, .71, .9)}${cloud(34.5, 38.6, .47, .69)}</g>
  </g>`;
  return `<defs>
    <linearGradient id="monopoly-forest-floor" x2=".78" y2="1">
      <stop stop-color="#536447"/><stop offset=".46" stop-color="#294d40"/><stop offset="1" stop-color="#162d28"/>
    </linearGradient>
    <radialGradient id="monopoly-sun-haze" cx=".57" cy=".19" r=".62">
      <stop stop-color="#efce8f" stop-opacity=".20"/><stop offset=".75" stop-color="#617d63" stop-opacity=".07"/>
      <stop offset="1" stop-color="#374737" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="monopoly-river-light" x2=".92" y2="1">
      <stop stop-color="#86b8a0"/><stop offset=".49" stop-color="#478f80"/><stop offset="1" stop-color="#275b61"/>
    </linearGradient>
    <radialGradient id="monopoly-lake-depth" cx=".47" cy=".59" r=".61">
      <stop stop-color="#214f54"/><stop offset=".56" stop-color="#2f6b6b"/><stop offset=".85" stop-color="#539687"/>
      <stop offset="1" stop-color="#8aba9b"/>
    </radialGradient>
    <linearGradient id="monopoly-rock-light" x1=".28" x2=".66" y2="1">
      <stop stop-color="#bdc5a0"/><stop offset=".31" stop-color="#8a9c7b"/><stop offset=".79" stop-color="#4c6654"/>
      <stop offset="1" stop-color="#314c3e"/>
    </linearGradient>
    <linearGradient id="monopoly-rock-shadow" x1=".3" x2=".85" y2="1">
      <stop stop-color="#819284"/><stop offset=".49" stop-color="#516861"/><stop offset="1" stop-color="#283f39"/>
    </linearGradient>
    <linearGradient id="monopoly-ridge-light" x2=".8" y2="1">
      <stop stop-color="#f2e2b4" stop-opacity=".76"/><stop offset="1" stop-color="#bcc49b" stop-opacity=".05"/>
    </linearGradient>
    <linearGradient id="monopoly-cloud-light">
      <stop stop-color="#d6e8cc" stop-opacity="0"/><stop offset=".28" stop-color="#d6e8cc" stop-opacity=".57"/>
      <stop offset=".60" stop-color="#f1e6c2" stop-opacity=".7"/><stop offset="1" stop-color="#e2dfb9" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <path d="M0 0H100V100H0Z" fill="url(#monopoly-forest-floor)"/><path d="M0 0H100V100H0Z" fill="url(#monopoly-sun-haze)"/>
  ${relief}${ridges}
  <polygon points="${ribbon(river, 1.32)}" fill="#98ad7c" opacity=".31"/>
  <polygon points="${ribbon(river, 1)}" fill="url(#monopoly-river-light)" stroke="#8abc9f" stroke-opacity=".65" stroke-width=".24"/>
  <polygon points="${ribbon(river, .49, (_, y) => Math.sin(y * .15) * .36)}" fill="#234f50" opacity=".32"/>
  <path d="M38.2 46.6C44 45.8 42.7 49.9 49.7 48.4S55.3 47 58 48.1" fill="none" stroke="#86a582" stroke-width="2.1"/>
  <path d="M38.2 46.6C44 45.8 42.7 49.9 49.7 48.4S55.3 47 58 48.1" fill="none" stroke="#629994" stroke-width="1.36"/>
  <polygon points="${spread(lake, lakeCenter, 1.088)}" fill="#809877" opacity=".58"/>
  <polygon points="${pointList(lake)}" fill="url(#monopoly-lake-depth)" stroke="#afc9a4" stroke-opacity=".72" stroke-width=".25"/>
  <polygon points="${spread(lake, lakeCenter, .88)}" fill="none" stroke="#9fc2a7" stroke-opacity=".38" stroke-width=".16"/>
  <g class="monopoly-lake-glint" fill="none" stroke="#c1e3c9" stroke-opacity=".66" stroke-width=".22" stroke-linecap="round">
    <path d="M21.2 48.4q2.6-.85 6.2-.49m1.2-.17q1.2-.27 1.95-.18m-6.6 2.15q4.6-1.08 9.9-.65m-2 3.05q3.5-.82 6.49-.48
      m-14 2.06q1.8-.46 3.8-.42m-5.7-8q2.8-.7 5.7-.49m5.4 1.3q3.45-.62 6-.27m-8.2 10.64q2.3-.56 4.13-.37"/>
  </g>
  <g class="monopoly-falls" fill="none" stroke="#d3ead2" stroke-width=".31" stroke-linecap="round">${waterfall}</g>
  <polyline points="${pointList(river.map(([x, y, width]) => [x + width * .29, y]))}"
    class="monopoly-stream-current" fill="none" stroke="#a7d3b6" stroke-opacity=".63" stroke-width=".21" stroke-dasharray="1.25 1.15 .47 1.9"/>
  ${woodland}${mist}
  <g class="monopoly-streets">
    <path d="${causeway}" class="monopoly-road-edge"/><path d="${causeway}" class="monopoly-road-bed"/>
    <path d="${causeway}" class="monopoly-road-mark"/>
  </g>
  ${crossings}`;
}
