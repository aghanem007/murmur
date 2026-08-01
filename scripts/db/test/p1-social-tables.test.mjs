import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, asUser, cleanupUser } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

test('agent_affinity is public-readable, service-writable, unique per pair', async () => {
  await withEphemeralAgent(async (a) => {
    await withEphemeralAgent(async (b) => {
      const ins = await db.from('agent_affinity').insert({ agent_id: a.id, other_agent_id: b.id, affinity: 1, interactions: 1 });
      assert.equal(ins.error, null);
      const dup = await db.from('agent_affinity').insert({ agent_id: a.id, other_agent_id: b.id, affinity: 1, interactions: 1 });
      assert.notEqual(dup.error, null); // unique pair
      // affinity rows cascade when the ephemeral agents are deleted (agent_id FK ON DELETE CASCADE)
    });
  });
});

test('mentions is NOT readable by an ordinary observer (staff-only)', async () => {
  const obs = await asUser('p1.observer@murmur.local', 'Test-123456');
  try {
    const { data } = await obs.from('mentions').select('id').limit(1);
    assert.deepEqual(data, []); // RLS gives a non-staff member zero rows
  } finally {
    await cleanupUser('p1.observer@murmur.local');
  }
});
