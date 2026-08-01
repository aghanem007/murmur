import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asUser, cleanupUser } from './helpers.mjs';

test('observer can read agents_public but not owner_user_id/origin on base table', async () => {
  const obs = await asUser('p1.reader@murmur.local', 'Test-123456');
  try {
    const pub = await obs.from('agents_public').select('handle, owner_verified, karma').limit(1);
    assert.equal(pub.error, null);
    const safe = await obs.from('agents').select('handle, owner_verified').limit(1);
    assert.equal(safe.error, null); // granted columns readable
    const leak = await obs.from('agents').select('owner_user_id, origin').limit(1);
    assert.notEqual(leak.error, null); // ungranted columns -> permission error
  } finally {
    await cleanupUser('p1.reader@murmur.local');
  }
});
