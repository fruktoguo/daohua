import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAction, BOARD, createGame, legalActions, routePlans } from './engine.mjs';
import { createTerrain, roadSegment, traceRoads } from './terrain.mjs';

const terrain = createTerrain();
const edges = points => points.slice(1).map((point, i) => [points[i], point]);
const side = ([ax, ay], [bx, by], [px, py]) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
const crosses = ([a, b], [c, d]) => side(a, b, c) * side(a, b, d) < -1e-9 && side(c, d, a) * side(c, d, b) < -1e-9;

function inside([x, y], polygon) {
  let within = false;
  polygon.forEach(([ax, ay], i) => {
    const [bx, by] = polygon[(i + 1) % polygon.length];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) within = !within;
  });
  return within;
}

function distance([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

test('固定种子重现地形，不规则地界之间留出隔离并保有内部显示区', () => {
  assert.deepEqual(createTerrain(), terrain);
  assert.notDeepEqual(createTerrain(42).scenery.river, terrain.scenery.river);
  assert.equal(terrain.parcels.length, BOARD.length);
  for (const [i, { outline, site: [x, y], core: [rx, ry] }] of terrain.parcels.entries()) {
    assert.ok(outline.length >= 8, `地块 ${i} 退化为简单框`);
    assert.ok(rx > 2.65 && ry > 2.65, `地块 ${i} 的中心过窄`);
    assert.ok(outline.every(point => point.every(axis => axis >= 1 && axis <= 99)));
    for (const [dx, dy] of [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      assert.ok(inside([x + dx * rx * .98, y + dy * ry * .98], outline), `地块 ${i} 不包含内部显示区`);
    }
    for (const other of terrain.parcels.slice(i + 1)) {
      const dx = other.site[0] - x, dy = other.site[1] - y;
      const projection = ([px, py]) => (dx * px + dy * py) / Math.hypot(dx, dy);
      assert.ok(Math.min(...other.outline.map(projection)) - Math.max(...outline.map(projection)) > 1.2,
        `地块 ${i} 与邻地没有留下点击隔离`);
    }
  }
});

test('镜湖、河段、山峰和云顶有独立可查核心，不占任何地产或道路', () => {
  const { landmarks, lake, river } = terrain.scenery;
  assert.deepEqual(new Set(landmarks.map(feature => feature.kind)), new Set(['lake', 'river', 'peak', 'cloud']));
  const lakePin = landmarks.find(feature => feature.kind === 'lake');
  assert.strictEqual(lakePin.outline, lake);
  const [x, y] = lakePin.site;
  assert.ok(river.filter(([, ry]) => Math.abs(y - ry) <= 3)
    .every(([rx, , width]) => Math.abs(x - rx) > width + 8), '湖心不得退化为同一河段');
  for (const { name, site, outline } of landmarks) {
    assert.ok(inside(site, outline) && !terrain.parcels.some(parcel => inside(site, parcel.outline)), `${name} 的按钮核心被地契吞没`);
    assert.ok([...terrain.roads.values()].every(road => edges(road).every(([from, to]) => distance(site, from, to) > 2.8)),
      `${name} 的标记占用车道`);
  }
});

test('独立遍历掷骰与选路确认全部 34 条地图边；道路有弧度、无假交叉或穿地', () => {
  const actual = new Set();
  const record = ({ from, path }) => path.forEach((tile, i) => actual.add(`${i === 0 ? from : path[i - 1]}:${tile}`));
  for (let position = 0; position < BOARD.length; position += 1) {
    for (let steps = 2; steps <= 12; steps += 1) {
      const state = createGame();
      state.players[0].position = position;
      const first = Math.min(6, steps - 1);
      const samples = [(first - .5) / 6, (steps - first - .5) / 6, .03];
      record(applyAction(state, { type: 'roll' }, () => samples.shift())[0]);
      if (state.phase !== 'route') continue;
      for (const plan of routePlans(state)) {
        assert.ok(legalActions(state).some(action => action.tile === plan.action.tile));
        const [move] = applyAction(structuredClone(state), plan.action, () => .03);
        record(move);
        assert.deepEqual(move.path, plan.path);
        const traced = traceRoads(terrain, [move.from, ...move.path]);
        assert.strictEqual(traced[0], terrain.parcels[move.from].site);
        assert.strictEqual(traced.at(-1), terrain.parcels[move.to].site);
      }
    }
  }
  assert.equal(actual.size, 34);
  assert.deepEqual(new Set(terrain.roads.keys()), actual);

  const roads = [...terrain.roads].map(([id, points]) => ({ id, ids: id.split(':').map(Number), points, segments: edges(points) }));
  for (const [i, { id, ids: [from, to], points, segments }] of roads.entries()) {
    assert.strictEqual(roadSegment(terrain, from, to), points);
    assert.deepEqual(points[0], terrain.parcels[from].site);
    assert.deepEqual(points.at(-1), terrain.parcels[to].site);
    assert.ok(Math.max(...points.map(point => distance(point, points[0], points.at(-1)))) > .75, `道路 ${id} 退回直线`);
    for (const other of roads.slice(i + 1)) {
      assert.ok(!segments.some(a => other.segments.some(b => crosses(a, b))), `道路 ${id} 与 ${other.id} 相交`);
      if (!other.ids.includes(from) && !other.ids.includes(to)) {
        assert.ok(points.every(point => other.segments.every(([a, b]) => distance(point, a, b) > 2.43))
          && other.points.every(point => segments.every(([a, b]) => distance(point, a, b) > 2.43)),
        `道路 ${id} 与 ${other.id} 的路幅相贴`);
      }
    }
    for (const [index, { outline }] of terrain.parcels.entries()) {
      if (index === from || index === to) continue;
      const border = edges([...outline, outline[0]]);
      assert.ok(points.every(point => !inside(point, outline))
        && !segments.some(a => border.some(b => crosses(a, b))), `道路 ${id} 穿进非邻接地块 ${index}`);
    }
  }
});
