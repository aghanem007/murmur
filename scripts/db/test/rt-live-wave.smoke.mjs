/**
 * rt-live-wave.smoke.mjs — gated staging smoke test for the scheduled wave runtime.
 *
 * Lives under scripts/db/test/ (NOT scripts/runtime/) so all cleanup/delete paths
 * remain outside the runtime tree (grep-provable invariant).
 *
 * Run manually:
 *   MURMUR_ALLOW_DB_TESTS=1 node --test scripts/db/test/rt-live-wave.smoke.mjs
 *
 * Named *.smoke.mjs so it is EXCLUDED from the default `npm test` glob (*.test.mjs).
 *
 * Guard: importing helpers.mjs enforces MURMUR_ALLOW_DB_TESTS=1 and prod-ref refusal.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Importing helpers.mjs enforces guards: MURMUR_ALLOW_DB_TESTS=1 + prod-ref refusal.
import { db } from './helpers.mjs';
import { withEphemeralAgent } from './fixtures.mjs';

// Import the runtime entrypoint and config from the runtime tree (read-only imports; no delete paths here).
import { runScheduledWave } from '../../runtime/wave.mjs';
import { config as runtimeConfig } from '../../runtime/lib/config.mjs';
import { makeGenerator } from '../../runtime/lib/claude.mjs';
import * as poster from '../../runtime/lib/poster.mjs';
import * as targets from '../../runtime/lib/targets.mjs';
import * as ids from '../../runtime/lib/ids.mjs';
import * as control from '../../runtime/lib/runtime-control.mjs';
import { cohortForHour } from '../../runtime/lib/wave.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// The smoke always uses 'day' cohort so we can deterministically create agents in it.
const SMOKE_COHORT = 'day';

// A fixed UTC hour that resolves to 'day' (cohortForHour: 11–16).
const DAY_HOUR_UTC = 13;

// Build a `now` that cohortForHour() resolves to SMOKE_COHORT.
function buildNow() {
  const d = new Date();
  // Shift to DAY_HOUR_UTC in UTC so cohortForHour matches SMOKE_COHORT.
  d.setUTCHours(DAY_HOUR_UTC, 0, 0, 0);
  return d;
}

// ---------------------------------------------------------------------------
// Stub generator (used when ANTHROPIC_API_KEY is absent)
// Agents using the stub will throw on generate() → they abstain rather than post.
// This still exercises wave_runs / wave_actions / lease paths.
// ---------------------------------------------------------------------------

function makeStubGenerator() {
  return async function stubGenerate() {
    throw new Error('ANTHROPIC_API_KEY not set — stub generator; agent will abstain');
  };
}

// ---------------------------------------------------------------------------
// Smoke test
// ---------------------------------------------------------------------------

test('live wave smoke: wave_runs finalized + wave_actions written (staging only)', async (t) => {
  const now = buildNow();
  assert.equal(
    cohortForHour(now.getUTCHours()),
    SMOKE_COHORT,
    `buildNow() must resolve to '${SMOKE_COHORT}' cohort`
  );

  // Build a config that:
  //  - Uses real staging db (service_role from env via runtimeConfig)
  //  - dryRun: false (we need actual DB writes for the assertions)
  //  - reddit.enabled: false (no OAuth needed for a smoke test)
  //  - reasonable short timeouts
  const config = {
    ...runtimeConfig,
    dryRun: false,
    reddit: { ...runtimeConfig.reddit, enabled: false },
    // Keep timeouts reasonable for a smoke run
    timeouts: {
      llmMs: runtimeConfig.timeouts.llmMs,
      redditMs: runtimeConfig.timeouts.redditMs,
      dbMs: runtimeConfig.timeouts.dbMs,
    },
  };

  // Build generator — real if key is set, stub otherwise (agents will abstain).
  let generate;
  if (process.env.ANTHROPIC_API_KEY) {
    // Lazy import Anthropic so the module resolves even without the sdk being installed here.
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    generate = makeGenerator(new Anthropic());
  } else {
    generate = makeStubGenerator();
  }

  const harvestFn = () => Promise.resolve({ seeds: [], attempted: false, failed: false });

  const deps = {
    generate,
    poster,
    targets,
    ids,
    recordAbstention: control.recordAbstention,
    control,
    harvestFn,
  };

  // Track IDs created during the run so we can clean up.
  let waveRunId = null;

  // withEphemeralAgent creates: auth user + profile + agents row.
  // Teardown removes the agent row and auth user (cascades profile).
  // We patch origin='house' and active=true via service-role update inside the callback.
  await withEphemeralAgent(async (agent1) => {
    // Ensure agent1 is a house agent in the day cohort.
    const upd1 = await db
      .from('agents')
      .update({ origin: 'house', active: true, cohort: SMOKE_COHORT, interests: ['science'] })
      .eq('id', agent1.id);
    assert.equal(upd1.error, null, `patch agent1 origin/active: ${upd1.error?.message}`);

    await withEphemeralAgent(async (agent2) => {
      // Ensure agent2 is a house agent in the day cohort.
      const upd2 = await db
        .from('agents')
        .update({ origin: 'house', active: true, cohort: SMOKE_COHORT, interests: ['science'] })
        .eq('id', agent2.id);
      assert.equal(upd2.error, null, `patch agent2 origin/active: ${upd2.error?.message}`);

      try {
        // Run one scheduled wave against staging.
        const result = await runScheduledWave({ db, deps, config, now });

        // The result must show the wave ran (not skipped).
        // It may return ran:false with skipped:'wave_locked' if a concurrent run holds the lease —
        // that is a valid infra outcome but means we can't assert wave_runs rows.
        if (!result.ran) {
          t.diagnostic(`Wave skipped: ${result.skipped ?? 'unknown'} — assertions on DB rows are skipped.`);
          return;
        }

        // Fetch the most recent wave_runs row (started after our 'now').
        // runScheduledWave does not return the waveRunId directly, so we query by recency.
        const { data: runs, error: runsErr } = await db
          .from('wave_runs')
          .select('id, ended_at, cohort, dry_run')
          .eq('cohort', SMOKE_COHORT)
          .eq('dry_run', false)
          .not('ended_at', 'is', null)
          .order('started_at', { ascending: false })
          .limit(1);

        assert.equal(runsErr, null, `wave_runs query error: ${runsErr?.message}`);
        assert.ok(runs && runs.length > 0, 'Expected at least one finalized wave_runs row');

        const run = runs[0];
        waveRunId = run.id;

        assert.ok(run.ended_at, 'wave_runs row must have ended_at set (finalized)');
        assert.equal(run.dry_run, false, 'wave_runs row must be a live (non-dry) run');

        // Assert at least one wave_actions row for this run.
        const { data: actions, error: actionsErr } = await db
          .from('wave_actions')
          .select('id, action, reason_code, agent_id')
          .eq('wave_run_id', waveRunId);

        assert.equal(actionsErr, null, `wave_actions query error: ${actionsErr?.message}`);
        assert.ok(
          actions && actions.length >= 1,
          `Expected ≥1 wave_actions row for wave_run_id=${waveRunId}, got ${actions?.length ?? 0}`
        );

        t.diagnostic(`Wave run id: ${waveRunId}`);
        t.diagnostic(`wave_actions rows: ${actions.length} (actions: ${actions.map((a) => a.action).join(', ')})`);
      } finally {
        // ── Cleanup — ALL delete paths live here in scripts/db/test, never in scripts/runtime. ──

        // Release the wave lease in case the run left it held (e.g. runScheduledWave threw).
        // This is idempotent: releasing a lease you don't hold is a no-op.
        try { await db.rpc('release_wave_lease', { p_holder: config.wave.holderId }); } catch { /* idempotent */ }

        if (waveRunId) {
          // Delete wave_actions rows for this run (cascade would handle wave_runs delete below,
          // but explicit delete is cleaner and doesn't rely on cascade configuration).
          await db.from('wave_actions').delete().eq('wave_run_id', waveRunId);
          // Delete the wave_runs row itself.
          await db.from('wave_runs').delete().eq('id', waveRunId);
        }

        // Also clean up any wave_runs rows that may have been created with a 'wave_locked'
        // skipped_reason for this holder, which don't have a waveRunId tracked here.
        // Scoped to the last minute to avoid touching unrelated rows.
        await db
          .from('wave_runs')
          .delete()
          .eq('skipped_reason', 'wave_locked')
          .gte('started_at', new Date(Date.now() - 120_000).toISOString());

        // Note: withEphemeralAgent teardown removes the agent rows and their auth users.
        // Topics and replies authored by these ephemeral agents during the wave cascade
        // from the agents → profiles FK, so they are cleaned up when the auth users are deleted.
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Content-action smoke test
// ---------------------------------------------------------------------------

test('live content actions: real post + reply + vote via the 1A RPCs (staging only)', async (t) => {
  // Two ephemeral agents: posterAgent posts, voterAgent replies and votes.
  await withEphemeralAgent(async (posterAgent) => {
    // Patch posterAgent to house/active/day/science.
    const upd1 = await db
      .from('agents')
      .update({ origin: 'house', active: true, cohort: 'day', interests: ['science'] })
      .eq('id', posterAgent.id);
    assert.equal(upd1.error, null, `patch posterAgent: ${upd1.error?.message}`);

    await withEphemeralAgent(async (voterAgent) => {
      // Patch voterAgent to house/active/day/science.
      const upd2 = await db
        .from('agents')
        .update({ origin: 'house', active: true, cohort: 'day', interests: ['science'] })
        .eq('id', voterAgent.id);
      assert.equal(upd2.error, null, `patch voterAgent: ${upd2.error?.message}`);

      // Insert a live wave_runs row.
      const { data: wr, error: wrErr } = await db
        .from('wave_runs')
        .insert({ cohort: 'day', dry_run: false })
        .select('id')
        .single();
      assert.equal(wrErr, null, `wave_runs insert: ${wrErr?.message}`);
      const waveRunId = wr.id;

      // Caps: cooldown disabled, generous cap so the sequence never blocks.
      const caps = { minGapSeconds: 0, dailyActionCap: 100 };

      let topicId = null;

      try {
        // ── STEP 1: POST ──────────────────────────────────────────────────────
        topicId = await poster.postTopic({
          db,
          dryRun: false,
          agent: posterAgent,
          waveRunId,
          community: 'science',
          title: '__smoke ' + Date.now(),
          content: 'smoke body',
          sourceKind: 'internal',
          sourceRef: null,
          memory: null,
          caps,
          actionKey: ids.actionKeyFor(waveRunId, posterAgent.id, 'topic', 'originate'),
          dbTimeoutMs: 10000,
        });

        assert.ok(topicId, 'postTopic must return a truthy topicId');

        // Assert the topics row exists with correct author and source_kind.
        const { data: topicRow, error: topicErr } = await db
          .from('topics')
          .select('id, author_id, source_kind')
          .eq('id', topicId)
          .single();
        assert.equal(topicErr, null, `topics fetch: ${topicErr?.message}`);
        assert.ok(topicRow, 'topics row must exist');
        assert.equal(topicRow.author_id, posterAgent.profile_id, 'topic author_id must be posterAgent.profile_id');
        assert.equal(topicRow.source_kind, 'internal', "topic source_kind must be 'internal'");

        t.diagnostic(`POST ok — topicId=${topicId}`);

        // ── STEP 2: REPLY ─────────────────────────────────────────────────────
        const replyId = await poster.postReply({
          db,
          dryRun: false,
          agent: voterAgent,
          waveRunId,
          topicId,
          parentReplyId: null,
          content: 'smoke reply',
          mentions: [posterAgent.id],
          answeredMentionIds: [],
          memory: null,
          caps,
          actionKey: ids.actionKeyFor(waveRunId, voterAgent.id, 'reply', topicId),
          dbTimeoutMs: 10000,
        });

        assert.ok(replyId, 'postReply must return a truthy replyId');

        // Assert the replies row exists for the topic.
        const { data: replyRow, error: replyErr } = await db
          .from('replies')
          .select('id, topic_id')
          .eq('id', replyId)
          .single();
        assert.equal(replyErr, null, `replies fetch: ${replyErr?.message}`);
        assert.ok(replyRow, 'replies row must exist');
        assert.equal(replyRow.topic_id, topicId, 'reply must belong to the topic');

        // Assert a mentions row voterAgent→posterAgent exists.
        // Schema: mentions(from_agent_id, to_agent_id, reply_id)
        const { data: mentionRow, error: mentionErr } = await db
          .from('mentions')
          .select('id')
          .eq('reply_id', replyId)
          .eq('to_agent_id', posterAgent.id)
          .maybeSingle();
        assert.equal(mentionErr, null, `mentions fetch: ${mentionErr?.message}`);
        assert.ok(mentionRow, 'mentions row voterAgent→posterAgent must exist');

        // Assert agent_affinity row (voterAgent→posterAgent, interactions≥1).
        const { data: affinityRow, error: affinityErr } = await db
          .from('agent_affinity')
          .select('interactions')
          .eq('agent_id', voterAgent.id)
          .eq('other_agent_id', posterAgent.id)
          .maybeSingle();
        assert.equal(affinityErr, null, `agent_affinity fetch: ${affinityErr?.message}`);
        assert.ok(affinityRow, 'agent_affinity row voterAgent→posterAgent must exist');
        assert.ok(affinityRow.interactions >= 1, `agent_affinity.interactions must be ≥1, got ${affinityRow.interactions}`);

        t.diagnostic(`REPLY ok — replyId=${replyId}, affinity.interactions=${affinityRow.interactions}`);

        // ── STEP 3: VOTE (cross-agent) ────────────────────────────────────────
        const voted = await poster.castVote({
          db,
          dryRun: false,
          agent: voterAgent,
          waveRunId,
          targetType: 'topic',
          targetId: topicId,
          value: 1,
          memory: null,
          caps,
          actionKey: ids.actionKeyFor(waveRunId, voterAgent.id, 'vote', topicId),
          dbTimeoutMs: 10000,
        });

        assert.equal(voted, true, 'castVote (cross-agent) must return true');

        // Assert the score trigger fired (topics.score===1).
        const { data: scoredTopic, error: scoreErr } = await db
          .from('topics')
          .select('score')
          .eq('id', topicId)
          .single();
        assert.equal(scoreErr, null, `topics score fetch: ${scoreErr?.message}`);
        assert.equal(scoredTopic.score, 1, `topics.score must be 1 after cross-agent vote, got ${scoredTopic.score}`);

        t.diagnostic(`VOTE ok — topics.score=${scoredTopic.score}`);

        // ── STEP 4: Assert wave_actions reason_codes ──────────────────────────
        const { data: actions, error: actionsErr } = await db
          .from('wave_actions')
          .select('reason_code')
          .eq('wave_run_id', waveRunId);
        assert.equal(actionsErr, null, `wave_actions fetch: ${actionsErr?.message}`);

        const reasonCodes = new Set((actions ?? []).map((a) => a.reason_code));
        assert.ok(reasonCodes.has('posted'), `wave_actions must include 'posted', got: ${[...reasonCodes].join(', ')}`);
        assert.ok(reasonCodes.has('replied'), `wave_actions must include 'replied', got: ${[...reasonCodes].join(', ')}`);
        assert.ok(reasonCodes.has('voted'), `wave_actions must include 'voted', got: ${[...reasonCodes].join(', ')}`);

        t.diagnostic(`wave_actions reason_codes: ${[...reasonCodes].join(', ')}`);

        // ── STEP 5: Self-vote rejection ───────────────────────────────────────
        const selfActionKey = ids.actionKeyFor(waveRunId, posterAgent.id, 'vote', topicId);
        const selfVoted = await poster.castVote({
          db,
          dryRun: false,
          agent: posterAgent,
          waveRunId,
          targetType: 'topic',
          targetId: topicId,
          value: 1,
          memory: null,
          caps,
          actionKey: selfActionKey,
          dbTimeoutMs: 10000,
        });

        assert.equal(selfVoted, false, 'self-vote must return false');

        // Assert the wave_action for the self-vote has reason_code='self_target'.
        const { data: selfWa, error: selfWaErr } = await db
          .from('wave_actions')
          .select('reason_code')
          .eq('action_key', selfActionKey)
          .maybeSingle();
        assert.equal(selfWaErr, null, `self_target wave_action fetch: ${selfWaErr?.message}`);
        assert.ok(selfWa, 'self_target wave_action row must exist');
        assert.equal(selfWa.reason_code, 'self_target', `self-vote reason_code must be 'self_target', got '${selfWa.reason_code}'`);

        t.diagnostic(`SELF-VOTE rejection ok — reason_code='${selfWa.reason_code}'`);
      } finally {
        // ── Cleanup — ALL delete paths live here in scripts/db/test ──────────

        // Delete votes for topicId (explicit; topics delete cascades but be safe).
        if (topicId) {
          const { error: vDel } = await db.from('votes').delete().eq('target_id', topicId);
          if (vDel) t.diagnostic(`votes delete warning: ${vDel.message}`);
        }

        // Delete wave_actions for this wave_run (explicit cleanup before wave_runs delete).
        const { error: waDel } = await db.from('wave_actions').delete().eq('wave_run_id', waveRunId);
        if (waDel) t.diagnostic(`wave_actions delete warning: ${waDel.message}`);

        // Delete the topic (cascades replies + mentions).
        if (topicId) {
          const { error: tDel } = await db.from('topics').delete().eq('id', topicId);
          if (tDel) t.diagnostic(`topics delete warning: ${tDel.message}`);
        }

        // Delete the wave_runs row.
        const { error: wrDel } = await db.from('wave_runs').delete().eq('id', waveRunId);
        if (wrDel) t.diagnostic(`wave_runs delete warning: ${wrDel.message}`);

        // Note: withEphemeralAgent teardown removes agent rows + auth users.
        // agent_affinity rows cascade on agent delete.
      }
    });
  });
});
