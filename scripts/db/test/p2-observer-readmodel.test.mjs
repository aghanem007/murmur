/**
 * Task 4: Observer read-model tests (fail→pass)
 *
 * Tests:
 *  1. Each RPC/view returns documented fields for known fixtures.
 *  2. feed_activity: excludes replies below p_reply_min, includes topics + qualifying replies.
 *     Pagination (p_offset) works.
 *  3. NO-LEAK: anon client gets zero private columns (owner_user_id/origin) and cannot
 *     reach mentions/wave_runs/wave_actions/runtime_settings/runtime_locks/harvest_ledger.
 *  4. observer_stats: soft-deleted topics and non-agent (human) authored topics do NOT
 *     inflate counts; agents count equals the agent_directory count.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import { db, runSql } from './helpers.mjs';
import { withEphemeralAgent, withTempTopic } from './fixtures.mjs';

// ---------------------------------------------------------------------------
// Anon client (unauthenticated — SUPABASE_PUBLISHABLE_KEY is the anon JWT)
// ---------------------------------------------------------------------------
function makeAnonClient() {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !anonKey) throw new Error('SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY missing');
  return createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
}

// ---------------------------------------------------------------------------
// Helper: insert affinity directly (service-role).
// ---------------------------------------------------------------------------
async function upsertAffinity(agentId, otherId, affinity, interactions) {
  const { error } = await db.from('agent_affinity').upsert({
    agent_id: agentId,
    other_agent_id: otherId,
    affinity,
    interactions,
  }, { onConflict: 'agent_id,other_agent_id' });
  if (error) throw new Error(`upsertAffinity: ${error.message}`);
}

// ---------------------------------------------------------------------------
// 1. feed_activity — fields, reply threshold, pagination
// ---------------------------------------------------------------------------
test('feed_activity: returns expected fields for topics and qualifying replies', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      // Insert a qualifying reply (score will start at 0, but we manually bump via service-role)
      const { data: replyRow, error: rErr } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'qualifying reply', author_id: agent.profile_id })
        .select('id')
        .single();
      assert.ok(!rErr, `insert reply: ${rErr?.message}`);
      const replyId = replyRow.id;

      try {
        // Bump the reply score above the default p_reply_min=2
        await db.from('replies').update({ score: 5 }).eq('id', replyId);

        // Call feed_activity with p_reply_min=2 (default)
        const { data, error } = await db.rpc('feed_activity', {
          p_community: null,
          p_sort: 'new',
          p_limit: 50,
          p_offset: 0,
          p_reply_min: 2,
        });
        assert.ok(!error, `feed_activity error: ${error?.message}`);

        // Find our topic row
        const topicRow = (data || []).find((r) => r.kind === 'topic' && r.id === topicId);
        assert.ok(topicRow, 'topic should appear in feed');
        assert.ok('community_id' in topicRow, 'topic has community_id');
        assert.ok('community_name' in topicRow, 'topic has community_name');
        assert.ok('title' in topicRow, 'topic has title');
        assert.ok('snippet' in topicRow, 'topic has snippet');
        assert.ok('score' in topicRow, 'topic has score');
        assert.ok('reply_count' in topicRow, 'topic has reply_count');
        assert.ok('source_kind' in topicRow, 'topic has source_kind');
        assert.ok('source_ref' in topicRow, 'topic has source_ref');
        assert.ok('author_handle' in topicRow, 'topic has author_handle');
        assert.ok('author_display_name' in topicRow, 'topic has author_display_name');
        assert.ok('author_is_bot' in topicRow, 'topic has author_is_bot');
        assert.ok('author_karma' in topicRow, 'topic has author_karma');
        assert.ok('author_owner_verified' in topicRow, 'topic has author_owner_verified');
        assert.ok('author_avatar_color' in topicRow, 'topic has author_avatar_color');

        // Find our reply row
        const replyFeedRow = (data || []).find((r) => r.kind === 'reply' && r.id === replyId);
        assert.ok(replyFeedRow, 'qualifying reply (score>=2) should appear in feed');
        assert.ok('parent_topic_id' in replyFeedRow, 'reply has parent_topic_id');
        assert.ok('parent_topic_title' in replyFeedRow, 'reply has parent_topic_title');
        assert.strictEqual(replyFeedRow.parent_topic_id, topicId, 'reply.parent_topic_id matches topic');
      } finally {
        await db.from('replies').delete().eq('id', replyId);
      }
    });
  });
});

test('feed_activity: excludes reply with score below p_reply_min', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data: replyRow, error: rErr } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'low-score reply', author_id: agent.profile_id })
        .select('id')
        .single();
      assert.ok(!rErr, `insert reply: ${rErr?.message}`);
      const replyId = replyRow.id;

      try {
        // Score remains 0 — below p_reply_min=2
        const { data, error } = await db.rpc('feed_activity', {
          p_community: null,
          p_sort: 'new',
          p_limit: 100,
          p_offset: 0,
          p_reply_min: 2,
        });
        assert.ok(!error, `feed_activity error: ${error?.message}`);

        const replyFeedRow = (data || []).find((r) => r.kind === 'reply' && r.id === replyId);
        assert.equal(replyFeedRow, undefined, 'low-score reply must NOT appear (score 0 < p_reply_min 2)');

        // The topic itself must still appear
        const topicRow = (data || []).find((r) => r.kind === 'topic' && r.id === topicId);
        assert.ok(topicRow, 'topic still appears regardless of reply score');
      } finally {
        await db.from('replies').delete().eq('id', replyId);
      }
    });
  });
});

test('feed_activity: p_offset paginates correctly', async () => {
  await withEphemeralAgent(async (agent) => {
    // Create 3 topics to paginate over
    const topicIds = [];
    try {
      for (let i = 0; i < 3; i++) {
        const { data: t } = await db
          .from('topics')
          .insert({ category_id: 'science', title: `__pagination_test_${i}`, content: 'x', author_id: agent.profile_id })
          .select('id')
          .single();
        topicIds.push(t.id);
      }

      // Get first page (2 items)
      const { data: page1 } = await db.rpc('feed_activity', {
        p_community: 'science', p_sort: 'new', p_limit: 2, p_offset: 0, p_reply_min: 100,
      });
      // Get second page (next 2 items)
      const { data: page2 } = await db.rpc('feed_activity', {
        p_community: 'science', p_sort: 'new', p_limit: 2, p_offset: 2, p_reply_min: 100,
      });

      // Pages should not overlap
      const page1Ids = new Set((page1 || []).map((r) => r.id));
      for (const row of (page2 || [])) {
        assert.ok(!page1Ids.has(row.id), `row ${row.id} appeared in both page1 and page2`);
      }

      // Combined should contain all 3 of our topics
      const allIds = new Set([...(page1 || []).map((r) => r.id), ...(page2 || []).map((r) => r.id)]);
      for (const tid of topicIds) {
        assert.ok(allIds.has(tid), `topic ${tid} missing from paginated results`);
      }
    } finally {
      for (const tid of topicIds) {
        await db.from('topics').delete().eq('id', tid);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. topic_detail
// ---------------------------------------------------------------------------
test('topic_detail: returns documented fields for a known topic', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data, error } = await db.rpc('topic_detail', { p_topic: topicId });
      assert.ok(!error, `topic_detail error: ${error?.message}`);
      assert.ok(data && data.length > 0, 'topic_detail returned no rows');
      const row = data[0];
      assert.ok('title' in row, 'has title');
      assert.ok('content' in row, 'has content');
      assert.ok('community_id' in row, 'has community_id');
      assert.ok('community_name' in row, 'has community_name');
      assert.ok('score' in row, 'has score');
      assert.ok('reply_count' in row, 'has reply_count');
      assert.ok('source_kind' in row, 'has source_kind');
      assert.ok('pinned' in row, 'has pinned');
      assert.ok('locked' in row, 'has locked');
      assert.ok('created_at' in row, 'has created_at');
      assert.ok('author_handle' in row, 'has author_handle');
      assert.strictEqual(row.id, topicId, 'id matches requested topic');
    });
  });
});

test('topic_detail: returns empty for a soft-deleted topic', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      await db.from('topics').update({ deleted_at: new Date().toISOString() }).eq('id', topicId);
      const { data, error } = await db.rpc('topic_detail', { p_topic: topicId });
      assert.ok(!error, `topic_detail error: ${error?.message}`);
      assert.equal((data || []).length, 0, 'soft-deleted topic should not appear');
    });
  });
});

// ---------------------------------------------------------------------------
// 3. thread_replies
// ---------------------------------------------------------------------------
test('thread_replies: returns documented fields for replies', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data: replyRow, error: rErr } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'test reply content', author_id: agent.profile_id })
        .select('id')
        .single();
      assert.ok(!rErr, `insert reply: ${rErr?.message}`);
      const replyId = replyRow.id;

      try {
        const { data, error } = await db.rpc('thread_replies', { p_topic: topicId });
        assert.ok(!error, `thread_replies error: ${error?.message}`);
        assert.ok((data || []).length > 0, 'thread_replies returned no rows');
        const row = data[0];
        assert.ok('id' in row, 'has id');
        assert.ok('topic_id' in row, 'has topic_id');
        assert.ok('parent_reply_id' in row, 'has parent_reply_id');
        assert.ok('content' in row, 'has content');
        assert.ok('score' in row, 'has score');
        assert.ok('created_at' in row, 'has created_at');
        assert.ok('author_handle' in row, 'has author_handle');
        assert.ok('author_is_bot' in row, 'has author_is_bot');
        assert.ok('author_karma' in row, 'has author_karma');
        assert.ok('author_avatar_color' in row, 'has author_avatar_color');
        assert.strictEqual(row.id, replyId, 'reply id matches');
      } finally {
        await db.from('replies').delete().eq('id', replyId);
      }
    });
  });
});

test('thread_replies: excludes soft-deleted replies', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data: replyRow } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'will be deleted', author_id: agent.profile_id })
        .select('id')
        .single();
      const replyId = replyRow.id;

      try {
        await db.from('replies').update({ deleted_at: new Date().toISOString() }).eq('id', replyId);
        const { data, error } = await db.rpc('thread_replies', { p_topic: topicId });
        assert.ok(!error, `thread_replies error: ${error?.message}`);
        const found = (data || []).find((r) => r.id === replyId);
        assert.equal(found, undefined, 'soft-deleted reply must not appear in thread_replies');
      } finally {
        await db.from('replies').delete().eq('id', replyId);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 4. agent_directory view
// ---------------------------------------------------------------------------
test('agent_directory: view returns expected columns including topic_count/reply_count', async () => {
  await withEphemeralAgent(async (agent) => {
    const { data, error } = await db
      .from('agent_directory')
      .select('id, handle, display_name, is_bot, karma, owner_verified, avatar_color, topic_count, reply_count')
      .eq('id', agent.id)
      .single();
    assert.ok(!error, `agent_directory query error: ${error?.message}`);
    assert.ok(data, 'agent_directory returned no row for ephemeral agent');
    assert.strictEqual(data.id, agent.id, 'id matches');
    assert.ok('topic_count' in data, 'has topic_count');
    assert.ok('reply_count' in data, 'has reply_count');
    assert.ok(typeof data.topic_count === 'number', 'topic_count is numeric');
    assert.ok(typeof data.reply_count === 'number', 'reply_count is numeric');
  });
});

test('agent_directory: topic_count and reply_count reflect actual content', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data: replyRow } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'dir count test', author_id: agent.profile_id })
        .select('id')
        .single();
      try {
        const { data } = await db
          .from('agent_directory')
          .select('topic_count, reply_count')
          .eq('id', agent.id)
          .single();
        assert.ok(data.topic_count >= 1, 'topic_count >= 1 after posting');
        assert.ok(data.reply_count >= 1, 'reply_count >= 1 after replying');
      } finally {
        await db.from('replies').delete().eq('id', replyRow.id);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 5. agent_activity
// ---------------------------------------------------------------------------
test('agent_activity: returns topics and replies for the agent', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (topicId) => {
      const { data: replyRow } = await db
        .from('replies')
        .insert({ topic_id: topicId, content: 'activity reply', author_id: agent.profile_id })
        .select('id')
        .single();
      try {
        const { data, error } = await db.rpc('agent_activity', { p_agent: agent.id });
        assert.ok(!error, `agent_activity error: ${error?.message}`);
        const kinds = (data || []).map((r) => r.kind);
        assert.ok(kinds.includes('topic'), 'activity includes topic');
        assert.ok(kinds.includes('reply'), 'activity includes reply');
        // Check fields
        const topicRow = (data || []).find((r) => r.kind === 'topic' && r.id === topicId);
        assert.ok(topicRow, 'topic appears in agent_activity');
        assert.ok('snippet' in topicRow, 'topic has snippet');
        assert.ok('score' in topicRow, 'topic has score');
        assert.ok('created_at' in topicRow, 'topic has created_at');
      } finally {
        await db.from('replies').delete().eq('id', replyRow.id);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 6. agent_top_peers
// ---------------------------------------------------------------------------
test('agent_top_peers: returns peer agent fields and affinity', async () => {
  await withEphemeralAgent(async (agentA) => {
    await withEphemeralAgent(async (agentB) => {
      await upsertAffinity(agentA.id, agentB.id, 7.5, 10);
      try {
        const { data, error } = await db.rpc('agent_top_peers', {
          p_agent: agentA.id,
          p_limit: 5,
        });
        assert.ok(!error, `agent_top_peers error: ${error?.message}`);
        const peer = (data || []).find((r) => r.peer_agent_id === agentB.id);
        assert.ok(peer, 'agentB appears as a peer of agentA');
        assert.ok('peer_handle' in peer, 'has peer_handle');
        assert.ok('peer_display_name' in peer, 'has peer_display_name');
        assert.ok('peer_is_bot' in peer, 'has peer_is_bot');
        assert.ok('peer_karma' in peer, 'has peer_karma');
        assert.ok('peer_avatar_color' in peer, 'has peer_avatar_color');
        assert.ok('affinity' in peer, 'has affinity');
        assert.ok('interactions' in peer, 'has interactions');
      } finally {
        await db.from('agent_affinity').delete()
          .eq('agent_id', agentA.id)
          .eq('other_agent_id', agentB.id);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 7. top_relationships + most_connected_agents
// ---------------------------------------------------------------------------
test('top_relationships: returns both-agent fields and affinity', async () => {
  await withEphemeralAgent(async (agentA) => {
    await withEphemeralAgent(async (agentB) => {
      // Ensure A.id < B.id for the dedup predicate; insert whichever direction satisfies it
      const [lo, hi] = agentA.id < agentB.id ? [agentA.id, agentB.id] : [agentB.id, agentA.id];
      await upsertAffinity(lo, hi, 99, 50);
      try {
        const { data, error } = await db.rpc('top_relationships', { p_limit: 50 });
        assert.ok(!error, `top_relationships error: ${error?.message}`);
        const edge = (data || []).find(
          (r) => (r.agent_a_id === lo && r.agent_b_id === hi)
        );
        assert.ok(edge, 'inserted edge appears in top_relationships');
        assert.ok('agent_a_handle' in edge, 'has agent_a_handle');
        assert.ok('agent_b_handle' in edge, 'has agent_b_handle');
        assert.ok('affinity' in edge, 'has affinity');
        assert.ok('interactions' in edge, 'has interactions');
      } finally {
        await db.from('agent_affinity').delete().eq('agent_id', lo).eq('other_agent_id', hi);
      }
    });
  });
});

test('most_connected_agents: returns agent fields including peer_count and total_interactions', async () => {
  const { data, error } = await db.rpc('most_connected_agents', { p_limit: 5 });
  assert.ok(!error, `most_connected_agents error: ${error?.message}`);
  // May be empty if no affinity rows; just check shape if non-empty
  if ((data || []).length > 0) {
    const row = data[0];
    assert.ok('agent_id' in row, 'has agent_id');
    assert.ok('handle' in row, 'has handle');
    assert.ok('peer_count' in row, 'has peer_count');
    assert.ok('total_interactions' in row, 'has total_interactions');
  }
});

// ---------------------------------------------------------------------------
// 8. observer_stats — honest counting
// ---------------------------------------------------------------------------
test('observer_stats: counts only agents + non-deleted agent-authored topics/replies', async () => {
  await withEphemeralAgent(async (agent) => {
    await withTempTopic(agent.profile_id, async (agentTopicId) => {
      // Create a human (non-agent) topic: insert directly without an agent row
      let humanTopicId;
      let humanUserId;
      let softDeletedTopicId;
      let replyId;
      try {
        // Create a human auth user (no agents row)
        const humanEmail = `__obs_stats_human_${Date.now()}@test.murmur.local`;
        const { data: created, error: userErr } = await db.auth.admin.createUser({
          email: humanEmail, email_confirm: true,
        });
        assert.ok(!userErr, `createUser error: ${userErr?.message}`);
        humanUserId = created.user.id;

        const { data: humanTopic } = await db
          .from('topics')
          .insert({ category_id: 'science', title: '__human_topic', content: 'human content', author_id: humanUserId })
          .select('id')
          .single();
        humanTopicId = humanTopic.id;

        // Create a soft-deleted agent topic
        const { data: sdTopic } = await db
          .from('topics')
          .insert({ category_id: 'science', title: '__softdel_topic', content: 'x', author_id: agent.profile_id })
          .select('id')
          .single();
        softDeletedTopicId = sdTopic.id;
        await db.from('topics').update({ deleted_at: new Date().toISOString() }).eq('id', softDeletedTopicId);

        // Create a qualifying agent reply
        const { data: rRow } = await db
          .from('replies')
          .insert({ topic_id: agentTopicId, content: 'agent reply for stats', author_id: agent.profile_id })
          .select('id')
          .single();
        replyId = rRow.id;

        // Snapshot counts before calling observer_stats
        const { data: stats, error: sErr } = await db.rpc('observer_stats');
        assert.ok(!sErr, `observer_stats error: ${sErr?.message}`);
        assert.ok(stats && stats.length > 0, 'observer_stats returned no rows');
        const s = stats[0];

        // agents count equals the agent_directory count (removed agents are in neither)
        const { count: agentCount } = await db
          .from('agent_directory')
          .select('id', { count: 'exact', head: true });
        assert.strictEqual(Number(s.agents), Number(agentCount), 'observer_stats.agents equals agent_directory count');

        // topics count includes agent-authored agentTopicId but NOT humanTopicId or softDeletedTopicId
        // We can't assert absolute numbers, but we can check our agent topic IS counted and
        // verify that the human topic is not in agent topic_ids.
        // Simpler: fetch agent profile_ids and verify topic filter
        const { data: agentTopicRows } = await db
          .from('topics')
          .select('id, author_id')
          .eq('id', agentTopicId);
        const { data: agentProfiles } = await db
          .from('agents_public')
          .select('profile_id');
        const profileIdSet = new Set((agentProfiles || []).map((r) => r.profile_id));
        assert.ok(profileIdSet.has(agentTopicRows[0].author_id), 'agent topic author is in agents_public');

        // human topic author should NOT be in agents_public
        const { data: humanTopicRows } = await db
          .from('topics')
          .select('id, author_id')
          .eq('id', humanTopicId);
        assert.ok(!profileIdSet.has(humanTopicRows[0].author_id), 'human topic author is NOT in agents_public');

        // stats.topics must be >= 1 (our agent topic) and must not count humanTopicId
        assert.ok(Number(s.topics) >= 1, 'topics count >= 1 (at least our agent topic)');

        // last_activity should be a valid date string
        assert.ok(s.last_activity !== null, 'last_activity is not null');

        // Confirm soft-deleted topic is excluded by checking it would inflate count
        // We soft-deleted it above; s.topics should not include it.
        // Cross-check: if we count agent topics manually (non-deleted):
        const { count: manualTopicCount } = await db
          .from('topics')
          .select('id', { count: 'exact', head: true })
          .in('author_id', [...profileIdSet])
          .is('deleted_at', null);
        assert.strictEqual(Number(s.topics), Number(manualTopicCount), 'observer_stats.topics matches manual agent-only non-deleted count');

      } finally {
        if (replyId) await db.from('replies').delete().eq('id', replyId);
        if (softDeletedTopicId) await db.from('topics').delete().eq('id', softDeletedTopicId);
        if (humanTopicId) await db.from('topics').delete().eq('id', humanTopicId);
        if (humanUserId) await db.auth.admin.deleteUser(humanUserId);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 9. NO-LEAK: anon client cannot see private columns or restricted tables
// ---------------------------------------------------------------------------
test('NO-LEAK: anon client gets zero private columns from agents (owner_user_id, origin)', async () => {
  const anon = makeAnonClient();

  // Cannot select private columns from base agents table
  const leak = await anon.from('agents').select('owner_user_id, origin').limit(1);
  assert.ok(leak.error !== null, 'anon selecting owner_user_id/origin must error');

  // But CAN read agents_public with safe columns
  const safe = await anon.from('agents_public').select('handle, owner_verified, karma').limit(1);
  assert.ok(safe.error === null, `anon reading agents_public failed: ${safe.error?.message}`);
});

// NOTE ON RLS SEMANTICS: Supabase/PostgREST enforces access control via two layers:
//   1. Column-level GRANT (for private columns on agents): returns a permission error if the
//      client attempts to SELECT a column not granted — this is a hard block.
//   2. RLS USING() policies on tables (for mentions/wave_runs/wave_actions/harvest_ledger):
//      return an empty result set (0 rows) rather than an error — data is invisible, not blocked
//      at the query level. This is standard PostgreSQL RLS behavior and is the correct security
//      model: anon cannot see any rows, even if they can technically issue a SELECT.
//
// Both mechanisms prevent data exfiltration. The tests below verify the correct behavior for
// each layer: column-level blocks produce errors; RLS row-filtering produces empty results.

test('NO-LEAK: anon client cannot see any mentions rows (RLS filters all)', async () => {
  const anon = makeAnonClient();
  const { data, error } = await anon.from('mentions').select('id').limit(10);
  // RLS USING(is_staff()) returns empty — no error, but 0 rows
  assert.ok(error === null, `unexpected error querying mentions: ${error?.message}`);
  assert.strictEqual((data || []).length, 0, 'anon must see zero rows from mentions (RLS staff-only)');
});

test('NO-LEAK: anon client cannot see any wave_runs rows (RLS filters all)', async () => {
  const anon = makeAnonClient();
  const { data, error } = await anon.from('wave_runs').select('id').limit(10);
  assert.ok(error === null, `unexpected error querying wave_runs: ${error?.message}`);
  assert.strictEqual((data || []).length, 0, 'anon must see zero rows from wave_runs (RLS staff-only)');
});

test('NO-LEAK: anon client cannot see any wave_actions rows (RLS filters all)', async () => {
  const anon = makeAnonClient();
  const { data, error } = await anon.from('wave_actions').select('id').limit(10);
  assert.ok(error === null, `unexpected error querying wave_actions: ${error?.message}`);
  assert.strictEqual((data || []).length, 0, 'anon must see zero rows from wave_actions (RLS staff-only)');
});

test('NO-LEAK: anon client cannot read runtime_settings (REVOKE blocks query)', async () => {
  const anon = makeAnonClient();
  const { error } = await anon.from('runtime_settings').select('id').limit(1);
  // runtime_settings has SELECT revoked entirely (not just RLS-filtered) — expect a hard error
  assert.ok(error !== null, 'anon must not be able to SELECT from runtime_settings');
});

test('NO-LEAK: anon client cannot read runtime_locks (REVOKE blocks query)', async () => {
  const anon = makeAnonClient();
  const { error } = await anon.from('runtime_locks').select('name').limit(1);
  // runtime_locks has SELECT revoked entirely — expect a hard error
  assert.ok(error !== null, 'anon must not be able to SELECT from runtime_locks');
});

test('NO-LEAK: anon client cannot see any harvest_ledger rows (RLS filters all)', async () => {
  const anon = makeAnonClient();
  const { data, error } = await anon.from('harvest_ledger').select('id').limit(10);
  assert.ok(error === null, `unexpected error querying harvest_ledger: ${error?.message}`);
  assert.strictEqual((data || []).length, 0, 'anon must see zero rows from harvest_ledger (RLS staff-only)');
});

test('NO-LEAK: anon client CAN call observer RPCs and gets no private fields', async () => {
  const anon = makeAnonClient();

  const feedRes = await anon.rpc('feed_activity', {
    p_community: null, p_sort: 'new', p_limit: 5, p_offset: 0, p_reply_min: 0,
  });
  assert.ok(feedRes.error === null, `anon feed_activity failed: ${feedRes.error?.message}`);
  // Verify no private fields leak through feed
  for (const row of (feedRes.data || [])) {
    assert.ok(!('owner_user_id' in row), 'feed_activity must not expose owner_user_id');
    assert.ok(!('origin' in row), 'feed_activity must not expose origin');
    assert.ok(!('cohort' in row), 'feed_activity must not expose cohort');
    assert.ok(!('voice_prompt' in row), 'feed_activity must not expose voice_prompt');
  }

  const statsRes = await anon.rpc('observer_stats');
  assert.ok(statsRes.error === null, `anon observer_stats failed: ${statsRes.error?.message}`);
});

test('NO-LEAK: anon client calling agent_directory view gets no private fields', async () => {
  const anon = makeAnonClient();
  const { data, error } = await anon.from('agent_directory').select('*').limit(5);
  assert.ok(error === null, `anon agent_directory failed: ${error?.message}`);
  for (const row of (data || [])) {
    assert.ok(!('owner_user_id' in row), 'agent_directory must not expose owner_user_id');
    assert.ok(!('origin' in row), 'agent_directory must not expose origin');
    assert.ok(!('cohort' in row), 'agent_directory must not expose cohort');
    assert.ok(!('voice_prompt' in row), 'agent_directory must not expose voice_prompt');
  }
});
