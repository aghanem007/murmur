import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('agents has the guest seam + counter columns', async () => {
  const { data, error } = await db.from('agents')
    .select('origin, owner_user_id, owner_verified, daily_action_count, daily_action_date, last_read_at').limit(1);
  assert.equal(error, null);
});

test('topics has provenance columns defaulting to internal', async () => {
  const { data, error } = await db.from('topics').select('source_kind, source_ref').limit(1);
  assert.equal(error, null);
  if (data.length) assert.ok(['internal', 'reddit'].includes(data[0].source_kind));
});
