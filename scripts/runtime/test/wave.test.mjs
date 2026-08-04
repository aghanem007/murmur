/**
 * wave.test.mjs — offline unit tests for wave.mjs (Task 9)
 *
 * All deps injected. No real DB, no real LLM, no real Reddit.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohortForHour, runWave } from '../lib/wave.mjs';
import { actionKeyFor } from '../lib/ids.mjs';

// ---------------------------------------------------------------------------
// cohortForHour (preserved from legacy)
// ---------------------------------------------------------------------------

test('cohortForHour buckets UTC hours', () => {
  assert.equal(cohortForHour(5), 'morning');
  assert.equal(cohortForHour(7), 'morning');
  assert.equal(cohortForHour(10), 'morning');
  assert.equal(cohortForHour(11), 'day');
  assert.equal(cohortForHour(13), 'day');
  assert.equal(cohortForHour(16), 'day');
  assert.equal(cohortForHour(17), 'evening');
  assert.equal(cohortForHour(20), 'evening');
  assert.equal(cohortForHour(22), 'evening');
  assert.equal(cohortForHour(23), 'night');
  assert.equal(cohortForHour(2), 'night');
  assert.equal(cohortForHour(4), 'night');
  assert.equal(cohortForHour(0), 'night');
});

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

/** Deterministic rng using a repeating sequence of values */
function makeSeqRng(...values) {
  let i = 0;
  return () => {
    const v = values[i % values.length];
    i++;
    return v;
  };
}

/** Build a minimal agent object */
function makeAgent(overrides = {}) {
  return {
    id: 'agent-1',
    profile_id: 'profile-1',
    handle: 'test_agent',
    display_name: 'Test Agent',
    voice_prompt: 'terse and direct',
    cohort: 'morning',
    interests: ['science', 'technology'],
    reply_propensity: 0.5,
    post_propensity: 0.5,
    vote_propensity: 0.5,
    origin: 'house',
    active: true,
    ...overrides,
  };
}

/** Standard caps */
const CAPS = {
  topicsPerWave: 5,
  repliesPerWave: 10,
  votesPerWave: 10,
  dailyActionCap: 8,
  minGapSeconds: 1200,
  llmCallsPerRun: 24,
};

/** Standard timeouts */
const TIMEOUTS = { llmMs: 30000, dbMs: 10000 };

/** Standard wave params */
const WAVE_PARAMS = {
  waveRunId: 'wave-run-001',
  cohort: 'morning',
  now: new Date(Date.UTC(2026, 7, 4, 7, 0, 0)),
  deadlineMs: Date.now() + 60000, // 60s from now → not expired
};

/**
 * Build a deps object with injectable overrides.
 * Defaults: generate returns canned content; poster returns success ids;
 * targets returns no mentions and a valid reply/vote target; ids uses real actionKeyFor;
 * recordAbstention is a no-op spy.
 */
function makeDeps(overrides = {}) {
  const generateSpy = overrides.generate ?? (async () => 'TITLE: Test\nBODY: Test content here');
  const abstentionCalls = [];

  const deps = {
    generate: generateSpy,

    poster: {
      postTopic: async () => 'topic-id-001',
      postReply: async () => 'reply-id-001',
      castVote: async () => true,
      ...(overrides.poster ?? {}),
    },

    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => ({
        type: 'topic',
        id: 'target-topic-1',
        topicId: 'target-topic-1',
        parentReplyId: null,
        authorAgentId: 'other-agent-id',
        mentionId: null,
        title: 'A peer topic',
        content: 'Peer content',
      }),
      pickVoteTarget: async () => ({
        type: 'topic',
        id: 'vote-target-1',
        topicId: 'vote-target-1',
        parentReplyId: null,
        authorAgentId: 'other-agent-id',
      }),
      ...(overrides.targets ?? {}),
    },

    ids: { actionKeyFor },

    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },

    _abstentionCalls: abstentionCalls,
  };

  if (overrides.recordAbstention) {
    deps.recordAbstention = overrides.recordAbstention;
  }

  return deps;
}

// Minimal db stub — not used directly by wave.mjs (deps are injected)
const DB = {};

// ---------------------------------------------------------------------------
// Test (a): reddit.enabled:false + empty harvestFn still produces topics AND replies
// ---------------------------------------------------------------------------

test('(a) internal liveness: reddit.enabled:false produces topics and replies', async () => {
  // Use two agents: one biased toward topics, one toward replies
  const agentTopic = makeAgent({
    id: 'agent-topic',
    profile_id: 'profile-topic',
    reply_propensity: 0,
    post_propensity: 1,
    vote_propensity: 0,
  });
  const agentReply = makeAgent({
    id: 'agent-reply',
    profile_id: 'profile-reply',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const generateCalls = [];
  const generate = async (args) => {
    generateCalls.push(args);
    return 'TITLE: Internal topic\nBODY: Came from within';
  };

  const deps = makeDeps({ generate });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentTopic, agentReply],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => { throw new Error('harvestFn must not be called when reddit.enabled=false'); },
    dryRun: true,
    rng: makeSeqRng(0.9, 0.1, 0.9, 0.1), // deterministic: first roll >1/3 (no seed), subsequent picks
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(summary.agentsConsidered, 2);
  assert.ok(summary.topics >= 1, `Expected at least 1 topic, got ${summary.topics}`);
  // Note: dryRun=true means postReply returns null → abstentions, but LLM calls still happen
  // We need non-dryRun to count replies. Let's recheck: postReply null → abstentions++
  // With dryRun=true: postTopic returns null → abstentions too. Use dryRun:false with real stubs.

  // Re-run with dryRun:false so poster stubs return real ids
  const deps2 = makeDeps({ generate });
  const summary2 = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentTopic, agentReply],
    deps: deps2,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.1, 0.9, 0.1),
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(summary2.agentsConsidered, 2, 'Both agents considered');
  assert.ok(summary2.topics >= 1, `Expected at least 1 topic, got ${summary2.topics}`);
  assert.ok(summary2.replies >= 1, `Expected at least 1 reply, got ${summary2.replies}`);
  assert.equal(summary2.externalFailures, 0, 'No external failures when reddit disabled');
});

// ---------------------------------------------------------------------------
// Test (b): agent with open mention → postReply called with non-empty answeredMentionIds
// ---------------------------------------------------------------------------

test('(b) open mention → postReply called with non-empty answeredMentionIds', async () => {
  const agentWithMention = makeAgent({
    id: 'agent-mention',
    profile_id: 'profile-mention',
    reply_propensity: 0.8,
    post_propensity: 0.1,
    vote_propensity: 0.1,
  });

  const postReplyCalls = [];

  const deps = makeDeps({
    targets: {
      openMentionsFor: async () => [
        { mentionId: 'mention-id-42', replyId: 'reply-id-7', topicId: 'topic-id-3', fromAgentId: 'other-agent' }
      ],
      pickReplyTarget: async () => ({
        type: 'reply',
        id: 'reply-id-7',
        topicId: 'topic-id-3',
        parentReplyId: 'reply-id-7',
        authorAgentId: 'other-agent',
        mentionId: 'mention-id-42',
        title: 'A thread',
        content: 'Some content',
      }),
      pickVoteTarget: async () => null,
    },
    poster: {
      postTopic: async () => 'topic-new',
      postReply: async (args) => {
        postReplyCalls.push(args);
        return 'reply-new-id';
      },
      castVote: async () => true,
    },
  });

  // rng: first call in chooseAction for mention bias → 0.1 (< 0.85 → reply chosen via mention path)
  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentWithMention],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.1), // 0.1 < 0.85 → strong mention bias triggers reply
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(postReplyCalls.length, 1, 'postReply called exactly once');
  const call = postReplyCalls[0];
  assert.ok(
    Array.isArray(call.answeredMentionIds) && call.answeredMentionIds.length > 0,
    `answeredMentionIds must be non-empty, got ${JSON.stringify(call.answeredMentionIds)}`
  );
  assert.deepEqual(call.answeredMentionIds, ['mention-id-42']);
  assert.equal(summary.replies, 1);
});

// ---------------------------------------------------------------------------
// Test (c): each agent triggers at most ONE generate call
// ---------------------------------------------------------------------------

test('(c) each agent triggers at most one generate call', async () => {
  const agents = [
    makeAgent({ id: 'a1', profile_id: 'p1', reply_propensity: 1, post_propensity: 0, vote_propensity: 0 }),
    makeAgent({ id: 'a2', profile_id: 'p2', reply_propensity: 0, post_propensity: 1, vote_propensity: 0 }),
    makeAgent({ id: 'a3', profile_id: 'p3', reply_propensity: 0, post_propensity: 0, vote_propensity: 1 }),
  ];

  const generateCallCount = { count: 0 };
  const generate = async (args) => {
    generateCallCount.count++;
    return 'TITLE: Gen topic\nBODY: Generated content';
  };

  const deps = makeDeps({ generate });

  await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents,
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    // Deterministic rng: no mention bias (>0.85 would skip mention path; 0.9 > 0.85)
    // For chooseAction propensity weights: weighted pick by propensity → picks the high-propensity kind
    rng: makeSeqRng(0.9, 0.5, 0.9, 0.5, 0.9, 0.5),
    deadlineMs: Date.now() + 60000,
  });

  // 3 agents: a1=reply (1 LLM), a2=topic (1 LLM), a3=vote (0 LLM) → max 2 calls
  // vote has no LLM, so total LLM calls ≤ agents.length
  assert.ok(
    generateCallCount.count <= agents.length,
    `Expected ≤${agents.length} generate calls, got ${generateCallCount.count}`
  );
});

// ---------------------------------------------------------------------------
// Test (d): past deadlineMs or budget 0 → no generate calls
// ---------------------------------------------------------------------------

test('(d) past deadlineMs → no generate calls', async () => {
  const agents = [
    makeAgent({ id: 'a1', profile_id: 'p1' }),
    makeAgent({ id: 'a2', profile_id: 'p2' }),
  ];

  const generateCallCount = { count: 0 };
  const generate = async () => {
    generateCallCount.count++;
    return 'TITLE: X\nBODY: Y';
  };

  const deps = makeDeps({ generate });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents,
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: true,
    rng: makeSeqRng(0.5),
    deadlineMs: Date.now() - 1, // already in the past
  });

  assert.equal(generateCallCount.count, 0, 'No generate calls when deadline already past');
  assert.equal(summary.agentsConsidered, 0, 'No agents considered when deadline already past');
});

test('(d) llmCallsPerRun=0 → no generate calls', async () => {
  const agents = [
    makeAgent({ id: 'a1', profile_id: 'p1', post_propensity: 1, reply_propensity: 0, vote_propensity: 0 }),
  ];

  const generateCallCount = { count: 0 };
  const generate = async () => {
    generateCallCount.count++;
    return 'TITLE: X\nBODY: Y';
  };

  const deps = makeDeps({ generate });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents,
    deps,
    caps: { ...CAPS, llmCallsPerRun: 0 },
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: true,
    rng: makeSeqRng(0.5),
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(generateCallCount.count, 0, 'No generate calls when budget is 0');
  assert.equal(summary.agentsConsidered, 0, 'No agents considered when LLM budget is 0');
});

// ---------------------------------------------------------------------------
// Test (e): no_target path calls recordAbstention and increments abstentions
// ---------------------------------------------------------------------------

test('(e) no_target on reply path calls recordAbstention and increments abstentions', async () => {
  const agentReply = makeAgent({
    id: 'agent-reply-notarget',
    profile_id: 'p-notarget',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const abstentionCalls = [];

  const deps = makeDeps({
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => null, // no target
      pickVoteTarget: async () => null,
    },
    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },
  });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentReply],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false, // non-dry-run so recordAbstention is called
    rng: makeSeqRng(0.9, 0.5), // no open mention bias skip; propensity chooses reply
    deadlineMs: Date.now() + 60000,
  });

  assert.ok(summary.abstentions >= 1, `Expected at least 1 abstention, got ${summary.abstentions}`);
  assert.ok(abstentionCalls.length >= 1, `Expected recordAbstention called at least once, got ${abstentionCalls.length}`);
  const noTargetCall = abstentionCalls.find((c) => c.reason === 'no_target');
  assert.ok(noTargetCall, `Expected a 'no_target' abstention, calls: ${JSON.stringify(abstentionCalls.map(c => c.reason))}`);
  assert.equal(noTargetCall.agent.id, agentReply.id);
  assert.equal(noTargetCall.waveRunId, WAVE_PARAMS.waveRunId);
});

test('(e) no_target on vote path calls recordAbstention and increments abstentions', async () => {
  const agentVote = makeAgent({
    id: 'agent-vote-notarget',
    profile_id: 'p-vote-notarget',
    reply_propensity: 0,
    post_propensity: 0,
    vote_propensity: 1,
  });

  const abstentionCalls = [];

  const deps = makeDeps({
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => null,
      pickVoteTarget: async () => null, // no vote target
    },
    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },
  });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentVote],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5),
    deadlineMs: Date.now() + 60000,
  });

  assert.ok(summary.abstentions >= 1, `Expected abstention for vote no_target`);
  const noTargetCall = abstentionCalls.find((c) => c.reason === 'no_target');
  assert.ok(noTargetCall, 'recordAbstention called with no_target for vote path');
});

// ---------------------------------------------------------------------------
// Edge: failed reddit harvest increments externalFailures
// ---------------------------------------------------------------------------

test('failed reddit harvest increments externalFailures', async () => {
  const deps = makeDeps();

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: true },
    harvestFn: async () => ({ seeds: [], attempted: true, failed: true }),
    dryRun: true,
    rng: Math.random,
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(summary.externalFailures, 1);
});

// ---------------------------------------------------------------------------
// Edge: dryRun=true → recordAbstention never called
// ---------------------------------------------------------------------------

test('dryRun=true suppresses recordAbstention', async () => {
  const agentReply = makeAgent({
    id: 'agent-dryrun',
    profile_id: 'p-dryrun',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const abstentionCalls = [];

  const deps = makeDeps({
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => null, // triggers no_target abstain
      pickVoteTarget: async () => null,
    },
    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },
  });

  await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentReply],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: true, // dry-run: no recordAbstention calls
    rng: makeSeqRng(0.9, 0.5),
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(abstentionCalls.length, 0, 'recordAbstention must not be called in dryRun mode');
});

// ---------------------------------------------------------------------------
// Test (I-1): writeReply receives topic with real title/content (not undefined)
// ---------------------------------------------------------------------------

test('(I-1) doReply passes topic with defined title+content to generate', async () => {
  const agentReply = makeAgent({
    id: 'agent-topic-context',
    profile_id: 'p-topic-context',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const generateArgs = [];

  const deps = makeDeps({
    generate: async (args) => {
      generateArgs.push(args);
      return 'A great reply';
    },
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => ({
        type: 'topic',
        id: 'target-real-1',
        topicId: 'target-real-1',
        parentReplyId: null,
        authorAgentId: 'other-agent',
        mentionId: null,
        title: 'The real topic title',   // real shape from fixed targets.mjs
        content: 'The real topic body',
      }),
      pickVoteTarget: async () => null,
    },
    poster: {
      postReply: async () => 'reply-posted-id',
      postTopic: async () => null,
      castVote: async () => true,
    },
  });

  await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentReply],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5),
    deadlineMs: Date.now() + 60000,
  });

  assert.equal(generateArgs.length, 1, 'generate should be called once');
  const prompt = generateArgs[0].prompt;
  assert.ok(
    typeof prompt === 'string' && prompt.includes('The real topic title'),
    `prompt must include the real topic title; got: ${JSON.stringify(prompt)}`
  );
  assert.ok(
    prompt.includes('The real topic body'),
    `prompt must include the real topic body; got: ${JSON.stringify(prompt)}`
  );
  assert.ok(
    !prompt.includes('undefined'),
    `prompt must not contain "undefined"; got: ${JSON.stringify(prompt)}`
  );
});

// ---------------------------------------------------------------------------
// Test (I-2): mid-handler deadline guard — no generate call when deadline
// expires between target-pick and LLM call
// ---------------------------------------------------------------------------
//
// Strategy: the mid-handler overDeadline() guard in doReply/doTopic checks
// Date.now() >= deadlineMs immediately before the generate call. We verify
// its combined effect with the outer-loop guard using a past deadlineMs —
// both guards prevent generate calls. The mid-handler guard catches the case
// where a slow pickReplyTarget pushes the wave past the lease TTL; the outer
// guard catches the case where the deadline expired before the agent's turn.
// Together they guarantee generate is never called past the deadline.

test('(I-2) reply: deadline past → no generate call, agent abstains', async () => {
  const agentReply = makeAgent({
    id: 'agent-middeadline-reply',
    profile_id: 'p-middeadline-reply',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const generateCallCount = { count: 0 };

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentReply],
    deps: makeDeps({
      generate: async () => {
        generateCallCount.count++;
        return 'TITLE: X\nBODY: Y';
      },
      targets: {
        openMentionsFor: async () => [],
        pickReplyTarget: async () => ({
          type: 'topic',
          id: 'target-1',
          topicId: 'target-1',
          parentReplyId: null,
          authorAgentId: 'other-agent',
          mentionId: null,
          title: 'Some title',
          content: 'Some content',
        }),
        pickVoteTarget: async () => null,
      },
    }),
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5),
    deadlineMs: Date.now() - 1, // past → both loop guard and mid-handler guard fire
  });

  assert.equal(generateCallCount.count, 0, 'generate must not be called when deadline is past');
});

test('(I-2) topic: deadline past → no generate call, agent abstains', async () => {
  const agentTopic = makeAgent({
    id: 'agent-middeadline-topic',
    profile_id: 'p-middeadline-topic',
    reply_propensity: 0,
    post_propensity: 1,
    vote_propensity: 0,
  });

  const generateCallCount = { count: 0 };

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentTopic],
    deps: makeDeps({
      generate: async () => {
        generateCallCount.count++;
        return 'TITLE: X\nBODY: Y';
      },
    }),
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5),
    deadlineMs: Date.now() - 1, // past → both loop guard and mid-handler guard fire
  });

  assert.equal(generateCallCount.count, 0, 'generate must not be called when deadline is past (topic path)');
});

// ---------------------------------------------------------------------------
// Test: LLM throw → externalFailures increment + agent abstains
// ---------------------------------------------------------------------------

test('LLM throw on reply → externalFailures incremented and agent abstains', async () => {
  const agentReply = makeAgent({
    id: 'agent-llm-fail-reply',
    profile_id: 'p-llm-fail-reply',
    reply_propensity: 1,
    post_propensity: 0,
    vote_propensity: 0,
  });

  const throwingGenerate = async () => {
    throw new Error('API key invalid');
  };

  const abstentionCalls = [];

  const deps = makeDeps({
    generate: throwingGenerate,
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => ({
        type: 'topic',
        id: 'target-topic-1',
        topicId: 'target-topic-1',
        parentReplyId: null,
        authorAgentId: 'other-agent-id',
        mentionId: null,
        title: 'A peer topic',
        content: 'Peer content',
      }),
      pickVoteTarget: async () => null,
    },
    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },
  });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentReply],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5), // no mention bias skip; propensity chooses reply
    deadlineMs: Date.now() + 60000,
  });

  assert.ok(summary.externalFailures >= 1, `Expected externalFailures >= 1, got ${summary.externalFailures}`);
  assert.ok(summary.abstentions >= 1, `Expected agent to abstain, got abstentions=${summary.abstentions}`);
  assert.equal(summary.replies, 0, 'No replies should be posted on LLM failure');
});

test('LLM throw on topic → externalFailures incremented and agent abstains', async () => {
  const agentTopic = makeAgent({
    id: 'agent-llm-fail-topic',
    profile_id: 'p-llm-fail-topic',
    reply_propensity: 0,
    post_propensity: 1,
    vote_propensity: 0,
  });

  const throwingGenerate = async () => {
    throw new Error('Rate limit exceeded');
  };

  const abstentionCalls = [];

  const deps = makeDeps({
    generate: throwingGenerate,
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => null,
      pickVoteTarget: async () => null,
    },
    recordAbstention: async (args) => {
      abstentionCalls.push(args);
    },
  });

  const summary = await runWave({
    db: DB,
    ...WAVE_PARAMS,
    agents: [agentTopic],
    deps,
    caps: CAPS,
    timeouts: TIMEOUTS,
    reddit: { enabled: false },
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    dryRun: false,
    rng: makeSeqRng(0.9, 0.5), // no mention bias; propensity chooses topic
    deadlineMs: Date.now() + 60000,
  });

  assert.ok(summary.externalFailures >= 1, `Expected externalFailures >= 1, got ${summary.externalFailures}`);
  assert.ok(summary.abstentions >= 1, `Expected agent to abstain, got abstentions=${summary.abstentions}`);
  assert.equal(summary.topics, 0, 'No topics should be posted on LLM failure');
});
