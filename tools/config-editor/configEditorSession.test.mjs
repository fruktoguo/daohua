import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareChanges, remainingChanges } from './src/context/editSession.ts';

test('保存发出后继续编辑，回执只清本次未再编辑的表，回退基线不被污染', () => {
  const rows = [{ id: '道具', _sourceFile: 'items/a.json', detail: { amount: 2 } }];
  const configs = { 'items.json': rows, 'maps.json': [], 'abilities.json': [] };
  const sent = ['items.json', 'maps.json'];
  const snapshot = prepareChanges(configs, configs, sent);
  rows[0].detail.amount = 3;
  assert.equal(snapshot['items.json'][0].detail.amount, 2);
  assert.equal(Object.hasOwn(snapshot, 'abilities.json'), false);
  const dirty = new Set(['items.json', 'maps.json', 'abilities.json']);
  assert.deepEqual([...remainingChanges(dirty, sent, new Set(['items.json']))], ['items.json', 'abilities.json']);
  assert.equal(dirty.size, 3);
});

test('清空后新建、复制缺少来源的首项仍沿用原分表，彻底空表才创建默认文件', () => {
  const file = 'items.json';
  const original = { [file]: [{ id: '甲', _sourceFile: 'items/古籍.json' }, { id: '乙', _sourceFile: 'items/药材.json' }] };
  const first = { id: '新增' };
  const copy = { id: '新增副本' };
  const rows = [copy, first, { id: '乙' }];
  const saved = prepareChanges({ [file]: rows }, original, [file]);
  assert.deepEqual(saved[file].map(item => item._sourceFile), ['items/古籍.json', 'items/古籍.json', 'items/药材.json']);
  assert.equal(first._sourceFile, undefined);
  assert.equal(copy._sourceFile, undefined);
  const empty = prepareChanges({ [file]: [first] }, { [file]: [] }, [file]);
  assert.equal(empty[file][0]._sourceFile, 'items/default.json');
});
