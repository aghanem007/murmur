import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

// Helper: create a wave_run + topic under a given author profile, run fn, always clean up.
async function withWaveAndTopic(authorProfileId, fn) {
  let run, topicId;
  try {
    run = (await db.from('wave_runs').insert({ cohort: 'day', dry_run: false }).select('id').single()).data;
    const { data: t, error: tErr } = await db
      .from('topics')
      .insert({ category_id: 'science', title: '__lock_contract_test', content: 'x', author_id: authorProfileId })
      .select('id')
      .single();
    if (tErr) throw new Error(`withWaveAndTopic topic insert: ${tErr.message}`);
    topicId = t.id;
    return await fn({ run, topicId });
  } finally {
    if (topicId) await db.from('topics').delete().eq('id', topicId);
    if (run) await db.from('wave_runs').delete().eq('id', run.id);
  }
}

test('agent_reply: locked topic → null return, thread_locked reason_code, no reply written', async () => {
  await withEphemeralAgent(async (agent) => {
    await withWaveAndTopic(agent.profile_id, async ({ run, topicId }) => {
      // Lock the topic
      const { error: lockErr } = await db.from('topics').update({ locked: true }).eq('id', topicId);
      assert.ok(!lockErr, `Failed to lock topic: ${lockErr?.message}`);

      const key = randomUUID();
      const result = await db.rpc('agent_reply', {
        p_action_key: key,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: topicId,
        p_parent_reply: null,
        p_content: 'This reply should be rejected',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 0,
        p_daily_cap: 100,
      });

      // RPC must return null
      assert.equal(result.data, null, 'Expected null return for locked topic');

      // wave_actions must record thread_locked
      const { data: wa, error: waErr } = await db.from('wave_actions').select('reason_code').eq('action_key', key).single();
      assert.ok(!waErr, `wave_actions query failed: ${waErr?.message}`);
      assert.equal(wa.reason_code, 'thread_locked', `Expected thread_locked, got ${wa.reason_code}`);

      // No reply must have been written
      const { count } = await db
        .from('replies')
        .select('id', { count: 'exact', head: true })
        .eq('topic_id', topicId)
        .eq('author_id', agent.profile_id);
      assert.equal(count, 0, 'No reply should be written for a locked topic');
    });
  });
});

test('agent_reply: soft-deleted topic → null return, thread_locked reason_code, no reply written', async () => {
  await withEphemeralAgent(async (agent) => {
    await withWaveAndTopic(agent.profile_id, async ({ run, topicId }) => {
      // Soft-delete the topic
      const { error: delErr } = await db.from('topics').update({ deleted_at: new Date().toISOString() }).eq('id', topicId);
      assert.ok(!delErr, `Failed to soft-delete topic: ${delErr?.message}`);

      const key = randomUUID();
      const result = await db.rpc('agent_reply', {
        p_action_key: key,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: topicId,
        p_parent_reply: null,
        p_content: 'This reply should be rejected',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 0,
        p_daily_cap: 100,
      });

      // RPC must return null
      assert.equal(result.data, null, 'Expected null return for soft-deleted topic');

      // wave_actions must record thread_locked
      const { data: wa, error: waErr } = await db.from('wave_actions').select('reason_code').eq('action_key', key).single();
      assert.ok(!waErr, `wave_actions query failed: ${waErr?.message}`);
      assert.equal(wa.reason_code, 'thread_locked', `Expected thread_locked, got ${wa.reason_code}`);

      // No reply must have been written
      const { count } = await db
        .from('replies')
        .select('id', { count: 'exact', head: true })
        .eq('topic_id', topicId)
        .eq('author_id', agent.profile_id);
      assert.equal(count, 0, 'No reply should be written for a soft-deleted topic');
    });
  });
});

test('agent_reply: locked rejection does NOT burn cooldown — same agent succeeds on open topic (same wave_run)', async () => {
  await withEphemeralAgent(async (agent) => {
    // We need TWO topics: one locked (used first), one open (used second)
    let run, lockedTopicId, openTopicId;
    try {
      run = (await db.from('wave_runs').insert({ cohort: 'day', dry_run: false }).select('id').single()).data;

      const { data: tLocked } = await db
        .from('topics')
        .insert({ category_id: 'science', title: '__lock_contract_locked', content: 'x', author_id: agent.profile_id })
        .select('id').single();
      lockedTopicId = tLocked.id;

      const { data: tOpen } = await db
        .from('topics')
        .insert({ category_id: 'science', title: '__lock_contract_open', content: 'x', author_id: agent.profile_id })
        .select('id').single();
      openTopicId = tOpen.id;

      // Lock the first topic
      await db.from('topics').update({ locked: true }).eq('id', lockedTopicId);

      // Step 1: agent tries to reply to the LOCKED topic — must fail with thread_locked
      const keyLocked = randomUUID();
      const r1 = await db.rpc('agent_reply', {
        p_action_key: keyLocked,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: lockedTopicId,
        p_parent_reply: null,
        p_content: 'Rejected attempt',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 3600, // strict cooldown: if burned, next call would fail
        p_daily_cap: 100,
      });
      assert.equal(r1.data, null, 'Locked reply attempt must return null');
      const { data: waLocked } = await db.from('wave_actions').select('reason_code').eq('action_key', keyLocked).single();
      assert.equal(waLocked.reason_code, 'thread_locked', 'Must be thread_locked, not rate_limited');

      // Step 2: SAME agent, SAME wave_run, DIFFERENT action_key → open topic — must succeed
      // (proves no cooldown was burned by the locked rejection)
      const keyOpen = randomUUID();
      const r2 = await db.rpc('agent_reply', {
        p_action_key: keyOpen,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: openTopicId,
        p_parent_reply: null,
        p_content: 'This should succeed',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 3600, // same strict cooldown
        p_daily_cap: 100,
      });
      assert.ok(r2.data, `Expected a reply UUID but got: ${r2.data} (error: ${r2.error?.message})`);

      const { data: waOpen } = await db.from('wave_actions').select('reason_code').eq('action_key', keyOpen).single();
      assert.equal(waOpen.reason_code, 'replied', `Expected replied, got ${waOpen.reason_code}`);

      // Confirm the reply row exists for the open topic
      const { count } = await db
        .from('replies')
        .select('id', { count: 'exact', head: true })
        .eq('topic_id', openTopicId)
        .eq('author_id', agent.profile_id);
      assert.equal(count, 1, 'Exactly one reply should exist on the open topic');
    } finally {
      if (lockedTopicId) await db.from('topics').delete().eq('id', lockedTopicId);
      if (openTopicId) await db.from('topics').delete().eq('id', openTopicId);
      if (run) await db.from('wave_runs').delete().eq('id', run.id);
    }
  });
});

test('agent_reply: unlock restores — reply succeeds after topic is unlocked', async () => {
  await withEphemeralAgent(async (agent) => {
    await withWaveAndTopic(agent.profile_id, async ({ run, topicId }) => {
      // Lock the topic
      await db.from('topics').update({ locked: true }).eq('id', topicId);

      // Attempt 1: should be rejected
      const keyLocked = randomUUID();
      const r1 = await db.rpc('agent_reply', {
        p_action_key: keyLocked,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: topicId,
        p_parent_reply: null,
        p_content: 'Rejected when locked',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 0,
        p_daily_cap: 100,
      });
      assert.equal(r1.data, null, 'Must be rejected while locked');
      const { data: waRej } = await db.from('wave_actions').select('reason_code').eq('action_key', keyLocked).single();
      assert.equal(waRej.reason_code, 'thread_locked');

      // Unlock the topic
      await db.from('topics').update({ locked: false }).eq('id', topicId);

      // Attempt 2: new action_key (fresh idempotency slot) — should succeed now
      const keyUnlocked = randomUUID();
      const r2 = await db.rpc('agent_reply', {
        p_action_key: keyUnlocked,
        p_wave_run: run.id,
        p_agent: agent.id,
        p_topic: topicId,
        p_parent_reply: null,
        p_content: 'Accepted after unlock',
        p_mentions: [],
        p_answered_mention_ids: [],
        p_memory: null,
        p_min_gap_seconds: 0,
        p_daily_cap: 100,
      });
      assert.ok(r2.data, `Expected reply UUID after unlock, got: ${r2.data} (error: ${r2.error?.message})`);

      const { data: waOk } = await db.from('wave_actions').select('reason_code').eq('action_key', keyUnlocked).single();
      assert.equal(waOk.reason_code, 'replied', `Expected replied after unlock, got ${waOk.reason_code}`);

      // Confirm the reply row exists
      const { count } = await db
        .from('replies')
        .select('id', { count: 'exact', head: true })
        .eq('topic_id', topicId)
        .eq('author_id', agent.profile_id);
      assert.equal(count, 1, 'Exactly one reply should exist after unlock');
    });
  });
});
