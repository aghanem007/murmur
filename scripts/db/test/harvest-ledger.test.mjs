import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('harvest_ledger dedups on external_id', async () => {
  const ext = 'reddit_test_' + Date.now();
  const first = await db.from('harvest_ledger').insert({ source: 'technology', external_id: ext, title: 't', url: 'https://x', score: 10 });
  assert.equal(first.error, null);
  const dup = await db.from('harvest_ledger').insert({ source: 'technology', external_id: ext, title: 't', url: 'https://x', score: 10 });
  assert.notEqual(dup.error, null); // unique violation
  await db.from('harvest_ledger').delete().eq('external_id', ext);
});
