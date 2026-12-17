import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedAgents } from '../seed-agents.mjs';

test('seedAgents stops before writing when a visiting agent holds a persona handle', async () => {
  const query = { select: () => query, eq: () => query, in: async () => ({ data: [{ handle: 'bit_rot' }], error: null }) };
  let created = 0;
  const db = {
    auth: { admin: {
      listUsers: async () => ({ data: { users: [] }, error: null }),
      createUser: async () => { created++; return { data: { user: { id: 'x' } }, error: null }; },
    } },
    from: () => query,
  };
  await assert.rejects(seedAgents({ db }), /bit_rot/);
  assert.equal(created, 0);
});
