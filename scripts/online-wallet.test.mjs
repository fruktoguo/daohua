import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changesFor } from './online-wallet.mjs';

test('只补发缺失的基础消耗品，不覆盖已有余额、变体或货币', () => {
  const backup = {
    items: { a: 'consumable', b: 'consumable', c: 'currency', d: 'consumable' },
    balances: [
      { assetId: 'a', variant: '', quantity: 3 },
      { assetId: 'b', variant: '特殊', quantity: 20 },
      { assetId: 'd', variant: '', quantity: 0 },
    ],
  };
  const sql = readFileSync(new URL('./fill-missing-consumables.sql', import.meta.url), 'utf8');
  assert.deepEqual(changesFor(backup, sql), ['b', 'd'].map(assetId => ({ assetId, before: 0, after: 1000000 })));
  assert.throws(() => changesFor(backup, 'UPDATE wallet SET quantity = -1'));
  assert.throws(() => changesFor(backup, 'DELETE FROM wallet'));
});
