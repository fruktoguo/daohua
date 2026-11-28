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

export function terrainArt({ roads, scenery: { hills, river, trees, bridges } }) {
  const causeway = [...roads.values()].map(points => `M${pointList(points)}`).join(' ');
  const hillTones = ['#354c3c', '#415842', '#2a493d', '#345640', '#293f38', '#3c4b3c'];
  const relief = hills.map((rings, index) => `<g stroke-linejoin="round">
    ${rings.map((ring, level) => `<polygon points="${pointList(ring)}" fill="${level % 2 ? '#a9b37b' : hillTones[index]}"
      fill-opacity="${level === 0 ? .64 : level % 2 ? .055 : .18}" stroke="${level > 2 ? '#a0a47a' : '#7b9a73'}"
      stroke-opacity="${.17 + .028 * level}" stroke-width=".17"/>`).join('')}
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
  return `<defs>
    <linearGradient id="monopoly-forest-floor" x2=".86" y2="1">
      <stop stop-color="#324f3e"/><stop offset=".48" stop-color="#203f36"/><stop offset="1" stop-color="#172e2d"/>
    </linearGradient>
    <linearGradient id="monopoly-river-light" x2=".92" y2="1">
      <stop stop-color="#4a8780"/><stop offset=".49" stop-color="#3c7d72"/><stop offset="1" stop-color="#235754"/>
    </linearGradient>
  </defs>
  <path d="M0 0H100V100H0Z" fill="url(#monopoly-forest-floor)"/>
  ${relief}
  <polygon points="${ribbon(river, 1.37)}" fill="#7c9980" opacity=".25"/>
  <polygon points="${ribbon(river, 1)}" fill="url(#monopoly-river-light)" stroke="#8abc9f" stroke-opacity=".65" stroke-width=".24"/>
  <polygon points="${ribbon(river, .55, (_, y) => Math.sin(y * .15) * .36)}" fill="#234f50" opacity=".45"/>
  <polyline points="${pointList(river.map(([x, y, width]) => [x + width * .29, y]))}"
    fill="none" stroke="#95c7a6" stroke-opacity=".52" stroke-width=".17" stroke-dasharray="1.25 1.15 .47 1.9"/>
  ${woodland}
  <g class="monopoly-streets">
    <path d="${causeway}" class="monopoly-road-edge"/><path d="${causeway}" class="monopoly-road-bed"/>
    <path d="${causeway}" class="monopoly-road-mark"/>
  </g>
  ${crossings}`;
}
