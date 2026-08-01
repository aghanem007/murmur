import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, asUser, cleanupUser } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

test('claim_agent_action is atomic: a second claim within the gap fails', async () => {
  await withEphemeralAgent(async (a) => {   // ephemeral — never touches a house agent
    const first = await db.rpc('claim_agent_action', { p_agent: a.id, p_min_gap_seconds: 3600, p_daily_cap: 100 });
    const second = await db.rpc('claim_agent_action', { p_agent: a.id, p_min_gap_seconds: 3600, p_daily_cap: 100 });
    assert.equal(first.data, true);
    assert.notEqual(second.data, true); // cooldown blocks it
  });
});

test('acquire_wave_lease grants once, blocks a second holder, releases', async () => {
  await Promise.resolve(db.rpc('release_wave_lease', { p_holder: '__test_h1' })).catch(() => {});
  try {
    const a = await db.rpc('acquire_wave_lease', { p_holder: '__test_h1', p_ttl_seconds: 600 });
    const b = await db.rpc('acquire_wave_lease', { p_holder: '__test_h2', p_ttl_seconds: 600 });
    assert.equal(a.data, true);
    assert.notEqual(b.data, true); // not expired -> not stolen
  } finally {
    await db.rpc('release_wave_lease', { p_holder: '__test_h1' }); // never leave the wave lease held
  }
});

test('control RPCs are gated: an observer cannot pause or read runtime status', async () => {
  const obs = await asUser('p1.ctl@murmur.local', 'Test-123456');
  try {
    const pause = await obs.rpc('set_runtime_paused', { p_paused: true });
    assert.notEqual(pause.error, null); // not executable / is_admin() raises
    const status = await obs.rpc('get_runtime_status');
    assert.notEqual(status.error, null); // is_staff() raises for a plain member
  } finally {
    await cleanupUser('p1.ctl@murmur.local');
  }
});
