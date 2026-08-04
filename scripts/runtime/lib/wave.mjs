/**
 * wave.mjs — agent-social-first wave orchestrator
 *
 * One action per agent per wave. Mentions first. Reddit optional.
 * CONTRACT: internal design notes
 */

import { writeReply, writeOriginalTopic } from './claude.mjs';

// ---------------------------------------------------------------------------
// cohortForHour
// ---------------------------------------------------------------------------

export function cohortForHour(h) {
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'day';
  if (h >= 17 && h < 23) return 'evening';
  return 'night';
}

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

/**
 * Weighted random pick from items using weights array.
 */
function weightedPick(items, weights, rng) {
  if (items.length === 0) return null;
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return items[Math.floor(rng() * items.length)];
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

/**
 * Choose one action kind for the agent.
 * Open mention → strong reply bias (0.85 weight).
 * Otherwise normalize propensities into a weighted pick.
 * Respects per-kind caps from summary.
 *
 * @param {Object} agent
 * @param {Function} rng
 * @param {boolean} hasOpenMention
 * @param {Object} summary - current summary (for cap checks)
 * @param {Object} caps - {repliesPerWave, topicsPerWave, votesPerWave}
 * @returns {'reply'|'topic'|'vote'|'abstain'}
 */
function chooseAction(agent, rng, hasOpenMention, summary, caps) {
  const replyOk = summary.replies < caps.repliesPerWave;
  const topicOk = summary.topics < caps.topicsPerWave;
  const voteOk = summary.votes < caps.votesPerWave;

  if (hasOpenMention && replyOk) {
    // Strong reply bias: 0.85 chance to reply, else fall through to normal pick
    if (rng() < 0.85) return 'reply';
  }

  // Build weighted choices from propensities, respecting caps
  const choices = [];
  const weights = [];

  if (replyOk) {
    choices.push('reply');
    weights.push(agent.reply_propensity ?? 0);
  }
  if (topicOk) {
    choices.push('topic');
    weights.push(agent.post_propensity ?? 0);
  }
  if (voteOk) {
    choices.push('vote');
    weights.push(agent.vote_propensity ?? 0);
  }

  if (choices.length === 0) return 'abstain';

  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return 'abstain';

  const picked = weightedPick(choices, weights, rng);
  return picked ?? 'abstain';
}

/**
 * maybeSeed — return a seed for the agent ~1-in-3 of the time when seeds
 * exist and at least one matches the agent's interests.
 *
 * @param {Array} seeds
 * @param {Object} agent
 * @param {Function} rng
 * @returns {Object|null}
 */
function maybeSeed(seeds, agent, rng) {
  if (!seeds || seeds.length === 0) return null;
  // Only offer a seed 1/3 of the time
  if (rng() > 1 / 3) return null;
  // Filter to seeds that match any of the agent's interests
  const matching = seeds.filter(
    (s) => s.source && agent.interests && agent.interests.includes(s.source)
  );
  if (matching.length === 0) return null;
  return matching[Math.floor(rng() * matching.length)];
}

/**
 * pickInterest — return a random element of agent.interests.
 *
 * @param {Object} agent
 * @param {Function} rng
 * @returns {string}
 */
function pickInterest(agent, rng) {
  if (!agent.interests || agent.interests.length === 0) return 'general';
  return agent.interests[Math.floor(rng() * agent.interests.length)];
}

// ---------------------------------------------------------------------------
// runWave
// ---------------------------------------------------------------------------

/**
 * Run one wave: each pre-filtered agent performs at most one action.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client (injected)
 * @param {Date} options.now - Wave start time
 * @param {string} options.waveRunId - Wave run ID
 * @param {string} options.cohort - Cohort name
 * @param {Array} options.agents - Pre-filtered house/active/cohort agents
 * @param {Object} options.deps - {generate, poster, targets, ids, recordAbstention}
 * @param {Object} options.caps - {topicsPerWave, repliesPerWave, votesPerWave, dailyActionCap, minGapSeconds, llmCallsPerRun}
 * @param {Object} options.timeouts - {llmMs, dbMs}
 * @param {Object} options.reddit - {enabled, ...}
 * @param {Function} options.harvestFn - Zero-arg closure returning {seeds, attempted, failed}
 * @param {boolean} options.dryRun
 * @param {Function} options.rng - () => [0,1)
 * @param {number} options.deadlineMs - Absolute wall-clock deadline (Date.now() >= deadlineMs → stop)
 * @returns {Promise<Object>} summary
 */
export async function runWave({
  db,
  now,
  waveRunId,
  cohort,
  agents,
  deps,
  caps,
  timeouts,
  reddit,
  harvestFn,
  dryRun,
  rng,
  deadlineMs,
}) {
  const summary = {
    agentsConsidered: 0,
    topics: 0,
    replies: 0,
    votes: 0,
    abstentions: 0,
    llmCalls: 0,
    estCostUsd: 0,
    externalFailures: 0,
    dbFailures: 0,
  };

  const dbTimeoutMs = timeouts.dbMs;

  // Deadline check (monotonic wall-clock)
  const overDeadline = () => Date.now() >= deadlineMs;

  // ---------------------------------------------------------------------------
  // Once per wave: optional Reddit harvest
  // ---------------------------------------------------------------------------
  const { seeds, attempted: _attempted, failed } = reddit.enabled
    ? await harvestFn()
    : { seeds: [], attempted: false, failed: false };

  if (failed) summary.externalFailures++;

  // ---------------------------------------------------------------------------
  // Per-agent loop
  // ---------------------------------------------------------------------------
  for (const agent of agents) {
    // Hard stop: deadline or LLM budget
    if (overDeadline() || summary.llmCalls >= caps.llmCallsPerRun) break;

    summary.agentsConsidered++;

    // ---- Determine if the agent has an open mention ----
    let hasOpenMention = false;
    try {
      const mentions = await deps.targets.openMentionsFor({
        db,
        agent,
        limit: 1,
        dbTimeoutMs,
      });
      hasOpenMention = mentions.length > 0;
    } catch (_err) {
      // DB failure checking mentions: default to no mention, count failure
      summary.dbFailures++;
    }

    // ---- Choose exactly one action ----
    const action = chooseAction(agent, rng, hasOpenMention, summary, caps);

    // ---- Execute the chosen action ----
    if (action === 'reply') {
      await doReply({ agent, db, deps, caps, timeouts, dbTimeoutMs, waveRunId, dryRun, rng, summary, overDeadline });
    } else if (action === 'topic') {
      await doTopic({ agent, db, deps, caps, timeouts, dbTimeoutMs, waveRunId, dryRun, rng, seeds, summary, overDeadline });
    } else if (action === 'vote') {
      await doVote({ agent, db, deps, caps, dbTimeoutMs, waveRunId, dryRun, rng, summary });
    } else {
      // abstain (propensity declined or all caps hit)
      await doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason: 'abstain', summary });
    }
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Action handlers
// ---------------------------------------------------------------------------

async function doReply({ agent, db, deps, caps, timeouts, dbTimeoutMs, waveRunId, dryRun, rng, summary, overDeadline }) {
  let t;
  try {
    t = await deps.targets.pickReplyTarget({ db, agent, rng, dbTimeoutMs });
  } catch (_err) {
    summary.dbFailures++;
    t = null;
  }

  if (!t) {
    await doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason: 'no_target', summary });
    return;
  }

  // Defense-in-depth: re-check deadline before making the LLM call.
  // A target lookup can take time; if the wave is now past its lease TTL, abstain.
  if (overDeadline()) {
    summary.abstentions++;
    if (!dryRun) {
      try {
        await deps.recordAbstention({
          db,
          waveRunId,
          agent,
          reason: 'abstain',
          actionKey: deps.ids.actionKeyFor(waveRunId, agent.id, 'skip', 'none'),
          dbTimeoutMs,
        });
      } catch (_err) {
        summary.dbFailures++;
      }
    }
    return;
  }

  let content;
  try {
    content = await writeReply({
      persona: agent,
      topic: { title: t.title, content: t.content },
      generate: deps.generate,
      timeoutMs: timeouts.llmMs,
    });
  } catch (e) {
    summary.llmCalls++;
    console.warn(`[wave] LLM failure for ${agent.handle ?? agent.id}: ${e.message}`);
    summary.externalFailures++;
    await doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason: 'abstain', summary });
    return;
  }
  summary.llmCalls++;

  const actionKey = deps.ids.actionKeyFor(waveRunId, agent.id, 'reply', t.id);
  let id;
  try {
    id = await deps.poster.postReply({
      db,
      dryRun,
      agent,
      waveRunId,
      topicId: t.topicId,
      parentReplyId: t.parentReplyId,
      content,
      mentions: t.authorAgentId ? [t.authorAgentId] : [],
      answeredMentionIds: t.mentionId ? [t.mentionId] : [],
      memory: { last: 'reply' },
      caps,
      actionKey,
      dbTimeoutMs,
    });
  } catch (_err) {
    summary.dbFailures++;
    id = null;
  }

  if (id) {
    summary.replies++;
  } else {
    summary.abstentions++;
  }
}

async function doTopic({ agent, db, deps, caps, timeouts, dbTimeoutMs, waveRunId, dryRun, rng, seeds, summary, overDeadline }) {
  const seed = maybeSeed(seeds, agent, rng);

  // Defense-in-depth: re-check deadline before making the LLM call.
  if (overDeadline()) {
    summary.abstentions++;
    if (!dryRun) {
      try {
        await deps.recordAbstention({
          db,
          waveRunId,
          agent,
          reason: 'abstain',
          actionKey: deps.ids.actionKeyFor(waveRunId, agent.id, 'skip', 'none'),
          dbTimeoutMs,
        });
      } catch (_err) {
        summary.dbFailures++;
      }
    }
    return;
  }

  let title, content;
  try {
    ({ title, content } = await writeOriginalTopic({
      persona: agent,
      seed,
      generate: deps.generate,
      timeoutMs: timeouts.llmMs,
    }));
  } catch (e) {
    summary.llmCalls++;
    console.warn(`[wave] LLM failure for ${agent.handle ?? agent.id}: ${e.message}`);
    summary.externalFailures++;
    await doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason: 'abstain', summary });
    return;
  }
  summary.llmCalls++;

  const community = seed?.source ?? pickInterest(agent, rng);
  const actionKey = deps.ids.actionKeyFor(
    waveRunId,
    agent.id,
    'topic',
    seed?.external_id ?? 'originate'
  );

  let id;
  try {
    id = await deps.poster.postTopic({
      db,
      dryRun,
      agent,
      waveRunId,
      community,
      title,
      content,
      sourceKind: seed ? 'reddit' : 'internal',
      sourceRef: seed?.external_id ?? null,
      memory: { last: 'topic' },
      caps,
      actionKey,
      dbTimeoutMs,
    });
  } catch (_err) {
    summary.dbFailures++;
    id = null;
  }

  if (id) {
    summary.topics++;
  } else {
    summary.abstentions++;
  }
}

async function doVote({ agent, db, deps, caps, dbTimeoutMs, waveRunId, dryRun, rng, summary }) {
  let t;
  try {
    t = await deps.targets.pickVoteTarget({ db, agent, rng, dbTimeoutMs });
  } catch (_err) {
    summary.dbFailures++;
    t = null;
  }

  if (!t) {
    await doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason: 'no_target', summary });
    return;
  }

  const value = rng() < 0.85 ? 1 : -1;
  const actionKey = deps.ids.actionKeyFor(waveRunId, agent.id, 'vote', t.id);

  let ok;
  try {
    ok = await deps.poster.castVote({
      db,
      dryRun,
      agent,
      waveRunId,
      targetType: t.type,
      targetId: t.id,
      value,
      memory: null,
      caps,
      actionKey,
      dbTimeoutMs,
    });
  } catch (_err) {
    summary.dbFailures++;
    ok = false;
  }

  if (ok) {
    summary.votes++;
  } else {
    summary.abstentions++;
  }
}

async function doAbstain({ agent, db, deps, dbTimeoutMs, waveRunId, dryRun, reason, summary }) {
  summary.abstentions++;
  if (!dryRun) {
    try {
      await deps.recordAbstention({
        db,
        waveRunId,
        agent,
        reason,
        actionKey: deps.ids.actionKeyFor(waveRunId, agent.id, 'skip', 'none'),
        dbTimeoutMs,
      });
    } catch (_err) {
      summary.dbFailures++;
    }
  }
}
