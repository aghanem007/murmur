import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('service client can reach the database', async () => {
  const { error } = await db.from('profiles').select('user_id', { head: true, count: 'exact' });
  assert.equal(error, null);
});
