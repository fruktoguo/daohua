import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceMenuBounds, referenceOptions } from './src/components/common/referenceMenu.ts';

test('外键菜单不超出可见视口，靠下向上展开，软键盘出现后仍能滚动', () => {
  for (const [width, height] of [[320, 568], [568, 320], [844, 390], [1366, 768], [360, 207]]) {
    const viewport = { width, height, offsetLeft: 9, offsetTop: 32 };
    for (const y of [3, 40, height / 2, height - 57, height + 5]) {
      const top = viewport.offsetTop + y;
      const box = referenceMenuBounds({ left: width - 150, top, bottom: top + 34, width: 480 }, viewport);
      assert.ok(box.left >= viewport.offsetLeft + 8 && box.left + box.width <= viewport.offsetLeft + width - 8);
      const upper = box.flip ? box.top - box.maxHeight : box.top;
      assert.ok(upper >= viewport.offsetTop + 8 && upper + box.maxHeight <= viewport.offsetTop + height - 8);
      assert.ok(box.maxHeight >= 144);
      if (y === height - 57 && height >= 320) assert.equal(box.flip, true);
      if (y === 40) assert.equal(box.flip, false);
    }
  }
});

test('同一份配表共用候选，重建索引后不复用旧名称，物品和装备列表保持各自范围', () => {
  const lookups = { itemList: [{ id: 'a', name: '灵草' }], equipmentList: [{ id: 'b', name: '长剑' }] };
  const items = referenceOptions(lookups, 'itemOnly');
  assert.equal(referenceOptions(lookups, 'itemOnly'), items);
  const all = referenceOptions(lookups, 'item');
  assert.equal(all.options[0], items.byId.get('a'));
  assert.equal(items.byId.has('b'), false);
  assert.equal(all.byId.get('b').title, '长剑');
  const changed = { ...lookups, itemList: [{ id: 'a', name: '灵花' }] };
  assert.equal(referenceOptions(changed, 'itemOnly').byId.get('a').title, '灵花');
  assert.equal(items.byId.get('a').title, '灵草');
});
