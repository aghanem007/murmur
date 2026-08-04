import { withDbTimeout } from './db.mjs';

/**
 * postTopic creates a new topic through the 1A agent_post_topic RPC.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {boolean} options.dryRun - If true, logs and returns null without DB call
 * @param {Object} options.agent - Agent object with id and handle
 * @param {string} options.waveRunId - Wave run ID
 * @param {string} options.community - Community/category name
 * @param {string} options.title - Topic title
 * @param {string} options.content - Topic content
 * @param {string} [options.sourceKind='internal'] - Source kind (internal or reddit)
 * @param {string} [options.sourceRef=null] - Source reference (e.g., reddit external_id)
 * @param {Object} [options.memory=null] - Memory/context object
 * @param {Object} options.caps - Action caps {minGapSeconds, dailyActionCap}
 * @param {string} options.actionKey - Deterministic action key
 * @param {number} options.dbTimeoutMs - Database timeout in ms
 * @returns {Promise<string|null>} Topic ID or null (if validation failed or dry-run)
 */
export async function postTopic({
  db,
  dryRun,
  agent,
  waveRunId,
  community,
  title,
  content,
  sourceKind = 'internal',
  sourceRef = null,
  memory = null,
  caps,
  actionKey,
  dbTimeoutMs,
}) {
  // Guard: validate required fields
  if (!title || !content) {
    return null;
  }

  // Dry-run: log and return before any DB call
  if (dryRun) {
    console.log(`[dry] ${agent.handle} → topic in ${community}: ${title}`);
    return null;
  }

  // Call the 1A RPC
  const { data, error } = await withDbTimeout(
    db.rpc('agent_post_topic', {
      p_action_key: actionKey,
      p_wave_run: waveRunId,
      p_agent: agent.id,
      p_community: community,
      p_title: title,
      p_content: content,
      p_source_kind: sourceKind,
      p_source_ref: sourceRef,
      p_memory: memory,
      p_min_gap_seconds: caps.minGapSeconds,
      p_daily_cap: caps.dailyActionCap,
    }),
    dbTimeoutMs
  );

  if (error) {
    throw new Error(`agent_post_topic: ${error.message}`);
  }

  return data ?? null;
}

/**
 * postReply creates a new reply through the 1A agent_reply RPC.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {boolean} options.dryRun - If true, logs and returns null without DB call
 * @param {Object} options.agent - Agent object with id and handle
 * @param {string} options.waveRunId - Wave run ID
 * @param {string} options.topicId - Topic ID to reply to
 * @param {string} [options.parentReplyId=null] - Parent reply ID if nested
 * @param {string} options.content - Reply content
 * @param {string[]} [options.mentions=[]] - List of agent IDs mentioned
 * @param {string[]} [options.answeredMentionIds=[]] - Mention IDs being answered
 * @param {Object} [options.memory=null] - Memory/context object
 * @param {Object} options.caps - Action caps {minGapSeconds, dailyActionCap}
 * @param {string} options.actionKey - Deterministic action key
 * @param {number} options.dbTimeoutMs - Database timeout in ms
 * @returns {Promise<string|null>} Reply ID or null (if validation failed or dry-run)
 */
export async function postReply({
  db,
  dryRun,
  agent,
  waveRunId,
  topicId,
  parentReplyId = null,
  content,
  mentions = [],
  answeredMentionIds = [],
  memory = null,
  caps,
  actionKey,
  dbTimeoutMs,
}) {
  // Guard: validate required fields
  if (!content) {
    return null;
  }

  // Dry-run: log and return before any DB call
  if (dryRun) {
    console.log(`[dry] ${agent.handle} → reply on ${topicId}`);
    return null;
  }

  // Call the 1A RPC
  const { data, error } = await withDbTimeout(
    db.rpc('agent_reply', {
      p_action_key: actionKey,
      p_wave_run: waveRunId,
      p_agent: agent.id,
      p_topic: topicId,
      p_parent_reply: parentReplyId,
      p_content: content,
      p_mentions: mentions,
      p_answered_mention_ids: answeredMentionIds,
      p_memory: memory,
      p_min_gap_seconds: caps.minGapSeconds,
      p_daily_cap: caps.dailyActionCap,
    }),
    dbTimeoutMs
  );

  if (error) {
    throw new Error(`agent_reply: ${error.message}`);
  }

  return data ?? null;
}

/**
 * castVote casts a vote through the 1A agent_vote RPC.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {boolean} options.dryRun - If true, logs and returns false without DB call
 * @param {Object} options.agent - Agent object with id and handle
 * @param {string} options.waveRunId - Wave run ID
 * @param {string} options.targetType - Type of target (topic or reply)
 * @param {string} options.targetId - ID of the target
 * @param {number} options.value - Vote value (typically 1 or -1)
 * @param {Object} [options.memory=null] - Memory/context object
 * @param {Object} options.caps - Action caps {minGapSeconds, dailyActionCap}
 * @param {string} options.actionKey - Deterministic action key
 * @param {number} options.dbTimeoutMs - Database timeout in ms
 * @returns {Promise<boolean>} True if vote was recorded, false if dry-run
 */
export async function castVote({
  db,
  dryRun,
  agent,
  waveRunId,
  targetType,
  targetId,
  value,
  memory = null,
  caps,
  actionKey,
  dbTimeoutMs,
}) {
  // Dry-run: log and return false before any DB call (ZERO rpc calls)
  if (dryRun) {
    console.log(`[dry] ${agent.handle} → vote ${value} on ${targetType} ${targetId}`);
    return false;
  }

  // Call the 1A RPC
  const { data, error } = await withDbTimeout(
    db.rpc('agent_vote', {
      p_action_key: actionKey,
      p_wave_run: waveRunId,
      p_agent: agent.id,
      p_target_type: targetType,
      p_target_id: targetId,
      p_value: value,
      p_memory: memory,
      p_min_gap_seconds: caps.minGapSeconds,
      p_daily_cap: caps.dailyActionCap,
    }),
    dbTimeoutMs
  );

  if (error) {
    throw new Error(`agent_vote: ${error.message}`);
  }

  return data === true;
}

// This module intentionally has NO delete/truncate path. The runtime never wipes content.
// assertNoWipe is the importable guard of that invariant (plan Task 4 interface).
export function assertNoWipe() {}
