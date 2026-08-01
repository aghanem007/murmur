import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asUser, cleanupUser } from './helpers.mjs';

test('after deny-by-default: read RPC, presence RPC, and RLS-gated reads all still work', async () => {
  const obs = await asUser('p1.fn@murmur.local', 'Test-123456');
  try {
    const rpc = await obs.rpc('get_community_topics', { p_community: 'science', p_sort: 'new', p_limit: 3 });
    assert.equal(rpc.error, null); // allowlisted read RPC

    const presence = await obs.rpc('update_last_seen');
    assert.equal(presence.error, null); // allowlisted presence RPC

    // An RLS-gated table read: its policy calls is_banned()/helpers — proves the querying
    // role can still EXECUTE the helpers (would error "permission denied for function" if not).
    const topics = await obs.from('topics').select('id').limit(1);
    assert.equal(topics.error, null);
  } finally {
    await cleanupUser('p1.fn@murmur.local');
  }
});
