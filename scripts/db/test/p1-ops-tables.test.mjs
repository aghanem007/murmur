import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, asUser, cleanupUser, runSql } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

test('wave_actions dedups on action_key and enforces the action CHECK', async () => {
  await withEphemeralAgent(async (a) => {
    const { data: run } = await db.from('wave_runs').insert({ cohort: 'day', dry_run: true }).select('id').single();
    const key = randomUUID();
    try {
      const first = await db.from('wave_actions').insert({ action_key: key, wave_run_id: run.id, agent_id: a.id, action: 'skip', reason_code: 'pending' });
      assert.equal(first.error, null);
      const dup = await db.from('wave_actions').insert({ action_key: key, wave_run_id: run.id, agent_id: a.id, action: 'skip', reason_code: 'pending' });
      assert.notEqual(dup.error, null); // unique action_key
      const bad = await db.from('wave_actions').insert({ action_key: randomUUID(), wave_run_id: run.id, agent_id: a.id, action: 'nope', reason_code: 'x' });
      assert.notEqual(bad.error, null); // CHECK rejects invalid action
    } finally {
      await db.from('wave_runs').delete().eq('id', run.id); // cascades wave_actions
    }
  });
});

test('runtime_settings has exactly one seeded row and rejects a second', async () => {
  const rows = await runSql('SELECT count(*)::int AS n FROM public.runtime_settings;');
  assert.equal(rows[0].n, 1); // seeded id=1
  let failed = false;
  try { await runSql('INSERT INTO public.runtime_settings (id, paused) VALUES (2, false);'); }
  catch { failed = true; }
  assert.equal(failed, true); // CHECK (id = 1) rejects a second row
});

test('runtime_settings/runtime_locks are unreadable by an observer', async () => {
  const obs = await asUser('p1.ops@murmur.local', 'Test-123456');
  try {
    const s = await obs.from('runtime_settings').select('paused');
    const l = await obs.from('runtime_locks').select('name');
    assert.notEqual(s.error, null); // SELECT revoked -> permission error
    assert.notEqual(l.error, null);
  } finally {
    await cleanupUser('p1.ops@murmur.local');
  }
});
