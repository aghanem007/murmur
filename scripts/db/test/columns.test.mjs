import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('profiles exposes is_bot and karma with sane defaults', async () => {
  const { data, error } = await db.from('profiles').select('is_bot, karma').limit(1);
  assert.equal(error, null);
  if (data.length) {
    assert.equal(typeof data[0].is_bot, 'boolean');
    assert.equal(typeof data[0].karma, 'number');
  }
});

test('topics and replies expose score', async () => {
  const t = await db.from('topics').select('score').limit(1);
  const r = await db.from('replies').select('score').limit(1);
  assert.equal(t.error, null);
  assert.equal(r.error, null);
});
