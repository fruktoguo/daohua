import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitView, localDelta, MAX_ZOOM, revealPoint, worldAt, zoomAt } from './camera.mjs';

const near = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-8, `${actual} ≠ ${expected}`));

test('地图短边决定正方形基底，改尺寸保留放大的中心世界点', () => {
  for (const [width, height] of [[320, 511], [243, 146], [513, 430]]) {
    const view = fitView(width, height);
    near([view.side, view.x, view.y], [Math.min(width, height), Math.max(0, width - height) / 2, Math.max(0, height - width) / 2]);
    near(worldAt(view, [width / 2, height / 2]), [50, 50]);
  }
  const view = zoomAt(fitView(360, 480), 2, [151, 215], [165, 230]);
  const portraitCenter = worldAt(view, [180, 240]);
  const wide = fitView(525, 312, view);
  assert.equal(wide.zoom, 2);
  near(worldAt(wide, [525 / 2, 156]), portraitCenter);
  const letterbox = fitView(629, 312, view);
  near(worldAt(letterbox, [629 / 2, 156]), [50, portraitCenter[1]]);
});

test('缩放与捏合移动共用世界锚点，触边时不能拖出空带', () => {
  const base = fitView(386, 228);
  const start = [203, 111], end = [241, 147];
  const zoom = zoomAt(base, 2.2, start, end);
  near(worldAt(zoom, end), worldAt(base, start));
  const max = zoomAt(zoom, 9, [200, 100], [-600, 800]);
  assert.equal(max.zoom, MAX_ZOOM);
  near([max.x, max.y], [max.width - max.side * max.zoom, 0]);
  assert.deepEqual(zoomAt(max, .1, [200, 100]), base);
});

test('键盘只移入被裁剪的地块核心，棋子局部位移不含镜头倍率', () => {
  const view = zoomAt(fitView(270, 360), 3.2, [135, 180]);
  assert.deepEqual(revealPoint(view, [55, 55]), view);
  const point = [91.5, 74.8];
  const revealed = revealPoint(view, point);
  assert.equal(revealed.zoom, view.zoom);
  const local = localDelta(point, [0, 0], revealed.side);
  const px = local[0] * revealed.zoom + revealed.x, py = local[1] * revealed.zoom + revealed.y;
  assert.ok(px > 0 && px < revealed.width && py > 0 && py < revealed.height);
  assert.equal(local[0], 247.05);
  near(worldAt(revealed, [px, py]), point);
});
