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
