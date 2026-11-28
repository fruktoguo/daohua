import { BRANCHES, OUTER_SIZE } from './engine.mjs';

const LANDMARKS = [
  [86, 89], [71, 91], [55, 88], [41, 93], [25, 88], [13, 81],
  [8, 69], [18, 59], [11, 49], [14, 37], [8, 25], [16, 14],
  [27, 8], [40, 12], [53, 8], [66, 15], [79, 10], [91, 16],
  [86, 28], [93, 39], [85, 50], [93, 60], [84, 70], [93, 78],
  [61, 75], [47, 68], [35, 77], [23, 70],
  [47, 24], [55, 36], [69, 39], [74, 25],
];
const DEFAULT_SEED = 0x28a9f35;
const TAU = 2 * Math.PI;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const roadKey = (from, to) => `${from}:${to}`;

function hash(x, y, seed) {
  let h = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801) ^ seed;
  h = Math.imul(h ^ h >>> 16, 2246822519);
  return ((h ^ h >>> 13) >>> 0) / 2 ** 31 - 1;
}

function noise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const u = smooth(x - ix), v = smooth(y - iy);
  return lerp(lerp(hash(ix, iy, seed), hash(ix + 1, iy, seed), u),
    lerp(hash(ix, iy + 1, seed), hash(ix + 1, iy + 1, seed), u), v);
}

// 四个频层，频率每层翻倍，振幅减半。地貌不占用掷骰或机缘的随机源。
function fractal(x, y, seed) {
  let height = 0;
  for (let octave = 0, f = 1; octave < 4; octave += 1, f *= 2) {
    height += noise(x * f, y * f, seed + 101 * octave) / f;
  }
  return height / 1.875;
}

function radial([x, y], rx, ry, seed, count, roughness, turn = 0) {
  return Array.from({ length: count }, (_, i) => {
    const angle = i * TAU / count + turn;
    const nx = Math.cos(angle), ny = Math.sin(angle);
    const radius = 1 + roughness * fractal(x * .23 + nx * 1.46, y * .19 + ny * 1.46, seed);
    return [x + rx * nx * radius, y + ry * ny * radius];
  });
}

function cut(points, nx, ny, limit) {
  const side = ([x, y]) => limit - x * nx - y * ny;
  const kept = [];
  for (const [i, point] of points.entries()) {
    const next = points[(i + 1) % points.length];
    const here = side(point), there = side(next);
    if (here >= 0) kept.push(point);
    if ((here >= 0) !== (there >= 0)) {
      const t = here / (here - there);
      kept.push([lerp(point[0], next[0], t), lerp(point[1], next[1], t)]);
    }
  }
  return kept;
}

function parcel(site, sites, index, seed) {
  const [x, y] = site;
  const width = 7.1 + 1.85 * fractal(x * .114, y * .114, seed + 81);
  const height = 6.3 + 1.65 * fractal(x * .13, y * .13, seed + 456);
  let outline = radial(site, width, height, seed + 349, 13 + index % 4, .49, index * .41);
  for (const [ox, oy] of sites) {
    const dx = ox - x, dy = oy - y, distance = Math.hypot(dx, dy);
    if (distance === 0 || distance > 35) continue;
    const nx = dx / distance, ny = dy / distance;
    outline = cut(outline, nx, ny, nx * x + ny * y + distance / 2 - .62);
  }
  for (const [nx, ny, limit] of [[1, 0, 98.65], [-1, 0, -1.35], [0, 1, 98.65], [0, -1, -1.35]]) {
    outline = cut(outline, nx, ny, limit);
  }
  const left = Math.min(...outline.map(point => point[0]));
  const top = Math.min(...outline.map(point => point[1]));
  const boxWidth = Math.max(...outline.map(point => point[0])) - left;
  const boxHeight = Math.max(...outline.map(point => point[1])) - top;
  // 轴对齐的内部区域用于文字、建筑和停车位；边界凸起不决定内容可用空间。
  const rx = Math.min(x - left, left + boxWidth - x);
  const ry = Math.min(y - top, top + boxHeight - y);
  const scale = Math.min(...outline.map(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length];
    const nx = by - ay, ny = ax - bx;
    return (nx * (ax - x) + ny * (ay - y)) / (Math.abs(nx) * rx + Math.abs(ny) * ry);
  }));
  return {
    site, outline, box: [left, top, boxWidth, boxHeight],
    core: [rx * scale, ry * scale],
    local: outline.map(([px, py]) => [(px - left) / boxWidth * 100, (py - top) / boxHeight * 100]),
  };
}

function curvedEdge(a, b, seed) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  const direction = hash(a[0] | 0, b[1] | 0, seed) < 0 ? -1 : 1;
  const span = Math.min(4.3, length * .235);
  return [a, ...Array.from({ length: 11 }, (_, i) => {
    const t = (i + 1) / 12;
    const x = lerp(a[0], b[0], t), y = lerp(a[1], b[1], t);
    // 路心的扰动向端点收敛；合流点仍是同一个实际地块。
    const bend = span * Math.sin(Math.PI * t) ** 2
      * (direction * .64 + .58 * fractal(x * .155, y * .155, seed + 971));
    return [x - dy / length * bend, y + dx / length * bend];
  }), b];
}

function makeScenery(seed, parcels, roads) {
  const streamGuide = [29, 33, 29, 30, 36, 50, 65, 68, 72, 79, 81, 86];
  function streamX(y) {
    const step = Math.max(0, Math.min(10.999, (y + 3) / 9.67));
    const at = Math.floor(step);
    return lerp(streamGuide[at], streamGuide[at + 1], smooth(step - at))
      + 3.6 * fractal(.8, y * .081, seed + 234);
  }
  function floodplain(y) {
    const widen = 4.35 * Math.exp(-((y - 54) ** 2) / 143);
    return 1.3 + widen + .9 * (1 + fractal(2.1, y * .132, seed + 541));
  }
  const river = Array.from({ length: 105 }, (_, i) => {
    const y = i - 2;
    return [streamX(y), y, floodplain(y)];
  });
  const hills = [
    [16, 20, 22, 24], [66, 15, 26, 17], [89, 39, 17, 25],
    [28, 57, 24, 25], [13, 85, 20, 23], [62, 83, 23, 15],
  ].map(([x, y, rx, ry], index) => {
    const rings = Array.from({ length: 6 }, (_, j) => {
      const extent = 1 - j * .13;
      return radial([x + j * .7, y - j * .61], rx * extent, ry * extent,
        seed + index * 331, 40, .37, index * .55);
    });
    return rings;
  });
  const bridges = [];
  for (const road of roads.values()) {
    for (let i = 0; i < road.length - 1; i += 1) {
      const [ax, ay] = road[i], [bx, by] = road[i + 1];
      const a = ax - streamX(ay), b = bx - streamX(by);
      if (Math.sign(a) === Math.sign(b)) continue;
      const t = a / (a - b), y = lerp(ay, by, t);
      const x = lerp(ax, bx, t);
      const angle = Math.atan2(by - ay, bx - ax) * 180 / Math.PI;
      bridges.push({ x, y, angle, width: Math.min(9, 2.6 * floodplain(y)) });
    }
  }
  const trees = [];
  for (let y = 4; y < 98; y += 3.1) {
    for (let x = 4; x < 98; x += 3.1) {
      const px = x + hash(x | 0, y | 0, seed + 11) * 1.32;
      const py = y + hash(x | 0, y | 0, seed + 12) * 1.32;
      if (fractal(px * .103, py * .103, seed + 13) < .25
          || Math.abs(px - streamX(py)) < floodplain(py) + 1.2
          || parcels.some(({ box: [lx, ly, w, h] }) =>
            px > lx - .6 && px < lx + w + .6 && py > ly - .65 && py < ly + h + .65)) continue;
      trees.push([px, py, .52 + .34 * (1 + hash(x | 0, y | 0, seed + 14))]);
    }
  }
  return { river, hills, trees, bridges };
}

export function createTerrain(seed = DEFAULT_SEED) {
  const sites = LANDMARKS.map(([x, y]) => [
    x + 2.25 * fractal(x * .171, y * .151, seed),
    y + 1.8 * fractal(x * .137, y * .165, seed + 389),
  ]);
  const parcels = sites.map((site, index) => parcel(site, sites, index, seed));
  const roads = new Map();
  const connect = (from, to) => roads.set(roadKey(from, to), curvedEdge(sites[from], sites[to], seed + from * 127 + to * 31));
  for (let index = 0; index < OUTER_SIZE; index += 1) connect(index, (index + 1) % OUTER_SIZE);
  for (const { entry, exit, tiles } of BRANCHES) {
    const path = [entry, ...tiles, exit];
    path.slice(1).forEach((to, i) => connect(path[i], to));
  }
  return { parcels, roads, scenery: makeScenery(seed, parcels, roads) };
}

export const roadSegment = (terrain, from, to) => terrain.roads.get(roadKey(from, to));
export const traceRoads = (terrain, tiles) => tiles.slice(1)
  .flatMap((tile, i) => roadSegment(terrain, tiles[i], tile).slice(i === 0 ? 0 : 1));
export const pointList = points => points.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(' ');
