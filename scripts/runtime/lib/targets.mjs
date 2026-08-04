/**
 * targets.mjs — read-model for selecting who/what an agent interacts with.
 *
 * Contract (authoritative — from phase1b plan):
 *   openMentionsFor  → [{mentionId, replyId, topicId, fromAgentId}]
 *   recentPeerContent → [{type, id, topicId, parentReplyId, authorAgentId, title, content}]
 *   pickReplyTarget  → target|null  (mention-first, affinity-weighted, non-repeating)
 *                       target includes {title, content} for LLM prompt consumption.
 *   pickVoteTarget   → target|null  (recent peer item, prefer un-voted)
 *
 * Rules:
 *   - Read-only: no inserts/updates/deletes anywhere in this module.
 *   - Every query is wrapped with withDbTimeout.
 *   - Own content is never returned.
 *   - Already-replied targets are excluded from the fallback path.
 *   - Targets may be authored by house OR guest agents (only actors are restricted).
 */

import { withDbTimeout } from './db.mjs';

// ---------------------------------------------------------------------------
// openMentionsFor
// ---------------------------------------------------------------------------

/**
 * Return unseen mentions addressed to this agent, oldest first.
 * For each mention, resolve the reply's topic_id, the reply content,
 * and the parent topic's title so the LLM prompt has real text.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {Object} options.agent - Agent row {id, profile_id, interests, ...}
 * @param {number} [options.limit=20] - Max rows
 * @param {number} options.dbTimeoutMs - DB query timeout ms
 * @returns {Promise<Array<{mentionId, replyId, topicId, fromAgentId, title, content}>>}
 */
export async function openMentionsFor({ db, agent, limit = 20, dbTimeoutMs }) {
  // Query unseen mentions addressed to this agent
  const { data: mentionRows, error: mentionErr } = await withDbTimeout(
    db
      .from('mentions')
      .select('id, from_agent_id, reply_id')
      .eq('to_agent_id', agent.id)
      .eq('seen', false)
      .order('created_at', { ascending: true })
      .limit(limit),
    dbTimeoutMs
  );
  if (mentionErr) throw mentionErr;
  if (!mentionRows || mentionRows.length === 0) return [];

  // Collect reply ids to resolve topic_id, reply content
  const replyIds = mentionRows.map((m) => m.reply_id).filter(Boolean);
  if (replyIds.length === 0) return [];

  const { data: replyRows, error: replyErr } = await withDbTimeout(
    db
      .from('replies')
      .select('id, topic_id, content')
      .in('id', replyIds),
    dbTimeoutMs
  );
  if (replyErr) throw replyErr;

  // Build map: reply_id → {topic_id, content}
  const replyMap = new Map((replyRows || []).map((r) => [r.id, r]));

  // Resolve topic state (title, locked, deleted_at) for the reply's parent topics.
  // Mentions whose parent topic is locked OR soft-deleted are excluded.
  const topicIds = [...new Set((replyRows || []).map((r) => r.topic_id).filter(Boolean))];
  let topicMap = new Map();
  if (topicIds.length > 0) {
    const { data: topicRows, error: topicErr } = await withDbTimeout(
      db
        .from('topics')
        .select('id, title, locked, deleted_at')
        .in('id', topicIds),
      dbTimeoutMs
    );
    if (topicErr) throw topicErr;
    topicMap = new Map((topicRows || []).map((t) => [t.id, t]));
  }

  return mentionRows.flatMap((m) => {
    const reply = replyMap.get(m.reply_id);
    const topicId = reply?.topic_id ?? null;
    const topic = topicId ? topicMap.get(topicId) : null;
    // Drop mentions whose parent topic is locked or soft-deleted
    if (topic && (topic.locked || topic.deleted_at != null)) return [];
    return [{
      mentionId: m.id,
      replyId: m.reply_id,
      topicId,
      fromAgentId: m.from_agent_id,
      title: topic?.title ?? null,
      content: reply?.content ?? null,
    }];
  });
}

// ---------------------------------------------------------------------------
// recentPeerContent
// ---------------------------------------------------------------------------

/**
 * Return recent non-deleted content authored by agents other than `agent`.
 * Topics are restricted to agent.interests (category_id in interests).
 * Resolves authorAgentId by matching author_id (profile_id) → agents.id.
 * Each returned item includes `title` and `content` for LLM prompt consumption:
 *   - type:'topic'  → title=topic.title, content=topic.content (body)
 *   - type:'reply'  → title=parent topic's title (resolved), content=reply.content
 *
 * @param {Object} options
 * @param {Object} options.db
 * @param {Object} options.agent - {id, profile_id, interests}
 * @param {string[]} [options.kinds=['topic','reply']] - Which content kinds to include
 * @param {number} [options.limit=40] - Max rows per kind
 * @param {number} options.dbTimeoutMs
 * @returns {Promise<Array<{type, id, topicId, parentReplyId, authorAgentId, title, content}>>}
 */
export async function recentPeerContent({
  db,
  agent,
  kinds = ['topic', 'reply'],
  limit = 40,
  dbTimeoutMs,
}) {
  const items = [];

  if (kinds.includes('topic')) {
    const { data: topicRows, error: topicErr } = await withDbTimeout(
      db
        .from('topics')
        .select('id, category_id, author_id, title, content, locked, deleted_at')
        .in('category_id', agent.interests)
        .is('deleted_at', null)
        .eq('locked', false)
        .order('created_at', { ascending: false })
        .limit(limit),
      dbTimeoutMs
    );
    if (topicErr) throw topicErr;

    for (const row of topicRows || []) {
      // Exclude own content (author_id is profile_id)
      if (row.author_id === agent.profile_id) continue;
      // Belt-and-suspenders: skip locked or soft-deleted topics even if the
      // DB filter above was bypassed (e.g. in tests with a fake DB).
      if (row.locked || row.deleted_at != null) continue;
      items.push({
        _authorProfileId: row.author_id,
        type: 'topic',
        id: row.id,
        topicId: row.id,
        parentReplyId: null,
        title: row.title ?? null,
        content: row.content ?? null,
      });
    }
  }

  if (kinds.includes('reply')) {
    const { data: replyRows, error: replyErr } = await withDbTimeout(
      db
        .from('replies')
        .select('id, topic_id, parent_reply_id, author_id, content')
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(limit),
      dbTimeoutMs
    );
    if (replyErr) throw replyErr;

    // Collect topic_ids from reply rows so we can resolve their titles and state.
    // Replies whose parent topic is locked OR soft-deleted are excluded.
    const replyTopicIds = [...new Set(
      (replyRows || [])
        .filter((r) => r.author_id !== agent.profile_id && r.topic_id)
        .map((r) => r.topic_id)
    )];

    let replyTopicMap = new Map();
    if (replyTopicIds.length > 0) {
      const { data: replyTopicRows, error: replyTopicErr } = await withDbTimeout(
        db
          .from('topics')
          .select('id, title, locked, deleted_at')
          .in('id', replyTopicIds),
        dbTimeoutMs
      );
      if (replyTopicErr) throw replyTopicErr;
      replyTopicMap = new Map((replyTopicRows || []).map((t) => [t.id, t]));
    }

    for (const row of replyRows || []) {
      if (row.author_id === agent.profile_id) continue;
      const parentTopic = replyTopicMap.get(row.topic_id);
      // Exclude replies whose parent topic is locked or soft-deleted
      if (parentTopic && (parentTopic.locked || parentTopic.deleted_at != null)) continue;
      items.push({
        _authorProfileId: row.author_id,
        type: 'reply',
        id: row.id,
        topicId: row.topic_id,
        parentReplyId: row.parent_reply_id ?? null,
        title: parentTopic?.title ?? null,
        content: row.content ?? null,
      });
    }
  }

  if (items.length === 0) return [];

  // Resolve authorAgentId: collect unique profile_ids and query agents
  const profileIds = [...new Set(items.map((i) => i._authorProfileId).filter(Boolean))];

  const { data: agentRows, error: agentErr } = await withDbTimeout(
    db
      .from('agents')
      .select('id, profile_id')
      .in('profile_id', profileIds),
    dbTimeoutMs
  );
  if (agentErr) throw agentErr;

  const profileToAgentId = new Map((agentRows || []).map((a) => [a.profile_id, a.id]));

  return items.map(({ _authorProfileId, ...rest }) => ({
    ...rest,
    authorAgentId: profileToAgentId.get(_authorProfileId) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// pickReplyTarget
// ---------------------------------------------------------------------------

/**
 * Pick the best reply target for the agent.
 * Priority:
 *   1. Oldest unseen mention → return it directly with mentionId set.
 *   2. Recent peer content (topic or reply), excluding already-replied targets,
 *      weighted by agent_affinity.affinity (higher = more likely picked).
 *
 * Never returns own content. `rng` is used for weighted/random selection.
 *
 * @param {Object} options
 * @param {Object} options.db
 * @param {Object} options.agent
 * @param {Function} options.rng - Random number generator () => [0,1)
 * @param {number} options.dbTimeoutMs
 * @returns {Promise<Object|null>}
 */
export async function pickReplyTarget({ db, agent, rng, dbTimeoutMs }) {
  // Step 1: Check for open mentions (highest priority)
  const mentions = await openMentionsFor({ db, agent, limit: 1, dbTimeoutMs });
  if (mentions.length > 0) {
    const m = mentions[0];
    return {
      type: 'reply',
      id: m.replyId,
      topicId: m.topicId,
      parentReplyId: m.replyId,
      authorAgentId: m.fromAgentId,
      mentionId: m.mentionId,
      title: m.title ?? null,
      content: m.content ?? null,
    };
  }

  // Step 2: Get recent peer content (topics + replies)
  const candidates = await recentPeerContent({
    db,
    agent,
    kinds: ['topic', 'reply'],
    limit: 40,
    dbTimeoutMs,
  });

  if (candidates.length === 0) return null;

  // Step 3: Exclude targets already replied to by this agent.
  // Query the agent's own replies to find topic_ids and parent_reply_ids already engaged.
  const { data: agentReplies, error: repliesErr } = await withDbTimeout(
    db
      .from('replies')
      .select('topic_id, parent_reply_id')
      .eq('author_id', agent.profile_id)
      .limit(200),
    dbTimeoutMs
  );
  if (repliesErr) throw repliesErr;

  // Build exclusion sets
  const repliedTopicIds = new Set();
  const repliedReplyIds = new Set();
  for (const r of agentReplies || []) {
    if (r.topic_id) repliedTopicIds.add(r.topic_id);
    if (r.parent_reply_id) repliedReplyIds.add(r.parent_reply_id);
  }

  const eligible = candidates.filter((c) => {
    if (c.type === 'topic') {
      return !repliedTopicIds.has(c.id);
    }
    // For replies: exclude if this reply id is already a parent we've replied to,
    // or if the whole topic is already engaged.
    return !repliedReplyIds.has(c.id) && !repliedTopicIds.has(c.topicId);
  });

  if (eligible.length === 0) return null;

  // Step 4: Affinity-weighted pick.
  // Query agent_affinity for this agent.
  const { data: affinityRows, error: affinityErr } = await withDbTimeout(
    db
      .from('agent_affinity')
      .select('other_agent_id, affinity')
      .eq('agent_id', agent.id),
    dbTimeoutMs
  );
  if (affinityErr) throw affinityErr;

  const affinityMap = new Map((affinityRows || []).map((a) => [a.other_agent_id, a.affinity]));

  // Assign weights: affinity + 1 (floor at 1 so all candidates have a chance)
  const weights = eligible.map((c) => Math.max(1, (affinityMap.get(c.authorAgentId) ?? 0) + 1));
  const picked = weightedPick(eligible, weights, rng);

  if (!picked) return null;

  return {
    ...picked,
    mentionId: null,
  };
}

// ---------------------------------------------------------------------------
// pickVoteTarget
// ---------------------------------------------------------------------------

/**
 * Pick a recent peer item for voting. Prefers items not already voted on.
 * Never returns own content.
 *
 * @param {Object} options
 * @param {Object} options.db
 * @param {Object} options.agent
 * @param {Function} options.rng
 * @param {number} options.dbTimeoutMs
 * @returns {Promise<Object|null>}
 */
export async function pickVoteTarget({ db, agent, rng, dbTimeoutMs }) {
  const candidates = await recentPeerContent({
    db,
    agent,
    kinds: ['topic', 'reply'],
    limit: 40,
    dbTimeoutMs,
  });

  if (candidates.length === 0) return null;

  // Optional: prefer un-voted items (query votes table where user_id = agent.profile_id)
  let votedIds = new Set();
  const { data: voteRows, error: voteErr } = await withDbTimeout(
    db
      .from('votes')
      .select('target_id')
      .eq('user_id', agent.profile_id)
      .limit(200),
    dbTimeoutMs
  );
  if (voteErr) throw new Error(`votes lookup: ${voteErr.message}`);
  if (voteRows) {
    votedIds = new Set(voteRows.map((v) => v.target_id));
  }

  // Prefer un-voted; if all voted, still pick from full candidate set
  const unvoted = candidates.filter((c) => !votedIds.has(c.id));
  const pool = unvoted.length > 0 ? unvoted : candidates;

  // Equal-weight random pick for vote targets
  const idx = Math.floor(rng() * pool.length);
  return pool[idx] ?? null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Weighted random pick from `items` using `weights` array.
 * @param {Array} items
 * @param {number[]} weights - Same length as items; all >= 0
 * @param {Function} rng - () => [0,1)
 * @returns {*} Picked item or null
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
