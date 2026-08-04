import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  openMentionsFor,
  recentPeerContent,
  pickReplyTarget,
  pickVoteTarget,
} from '../lib/targets.mjs';

// ---------------------------------------------------------------------------
// Fake DB builder factory
// Supports: .from(table).select().eq().in().order().limit().abortSignal()
// Each table can return different data.
// ---------------------------------------------------------------------------
function makeDb(tableData = {}) {
  // tableData: { 'mentions': [{...}], 'replies': [{...}], ... }
  // A single call to .from(table) creates a builder scoped to that table.
  const calls = [];

  function chainBuilder(data, error = null) {
    const b = {
      _filters: [],
      select(cols) {
        calls.push({ op: 'select', cols });
        return this;
      },
      eq(col, val) {
        calls.push({ op: 'eq', col, val });
        this._filters.push({ op: 'eq', col, val });
        return this;
      },
      is(col, val) {
        calls.push({ op: 'is', col, val });
        this._filters.push({ op: 'is', col, val });
        return this;
      },
      in(col, vals) {
        calls.push({ op: 'in', col, vals });
        return this;
      },
      order(col, opts) {
        calls.push({ op: 'order', col, opts });
        return this;
      },
      limit(n) {
        calls.push({ op: 'limit', n });
        return this;
      },
      // abortSignal makes it a thenable for withDbTimeout
      abortSignal(signal) {
        return Promise.resolve({ data, error });
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve({ data, error }).then(onFulfilled, onRejected);
      },
    };
    return b;
  }

  return {
    calls,
    from(table) {
      calls.push({ op: 'from', table });
      const rows = tableData[table] !== undefined ? tableData[table] : [];
      return chainBuilder(rows);
    },
  };
}

// ---------------------------------------------------------------------------
// Helper: agent fixture
// ---------------------------------------------------------------------------
const AGENT = {
  id: 'agent-self',
  profile_id: 'profile-self',
  handle: 'self_handle',
  interests: ['cat-1', 'cat-2'],
  origin: 'house',
  active: true,
  cohort: 'morning',
};

const OTHER_PROFILE_ID = 'profile-other';
const OTHER_AGENT_ID = 'agent-other';

// ---------------------------------------------------------------------------
// openMentionsFor
// ---------------------------------------------------------------------------

test('openMentionsFor returns [] when no unseen mentions', async () => {
  const db = makeDb({ mentions: [], replies: [] });
  const result = await openMentionsFor({ db, agent: AGENT, limit: 10, dbTimeoutMs: 5000 });
  assert.deepEqual(result, []);
});

test('openMentionsFor returns mention rows with replyId resolved', async () => {
  // The module queries mentions where to_agent_id = agent.id and seen=false,
  // then resolves topic_id from replies.
  const mentionRow = {
    id: 'mention-1',
    from_agent_id: OTHER_AGENT_ID,
    reply_id: 'reply-10',
  };
  const replyRow = { id: 'reply-10', topic_id: 'topic-5' };

  const db = makeDb({
    mentions: [mentionRow],
    replies: [replyRow],
  });

  const result = await openMentionsFor({ db, agent: AGENT, limit: 10, dbTimeoutMs: 5000 });
  assert.equal(result.length, 1);
  assert.equal(result[0].mentionId, 'mention-1');
  assert.equal(result[0].replyId, 'reply-10');
  assert.equal(result[0].topicId, 'topic-5');
  assert.equal(result[0].fromAgentId, OTHER_AGENT_ID);
});

// ---------------------------------------------------------------------------
// recentPeerContent
// ---------------------------------------------------------------------------

test('recentPeerContent excludes agent own content', async () => {
  // Items whose author_id equals agent.profile_id should be excluded
  const selfTopic = { id: 'topic-self', category_id: 'cat-1', author_id: 'profile-self', deleted_at: null, title: 'Self topic', content: 'Self body' };
  const peerTopic = { id: 'topic-peer', category_id: 'cat-1', author_id: 'profile-other', deleted_at: null, title: 'Peer topic', content: 'Peer body' };

  const db = makeDb({
    topics: [selfTopic, peerTopic],
    replies: [],
    agents: [{ id: OTHER_AGENT_ID, profile_id: 'profile-other' }],
  });

  const result = await recentPeerContent({
    db,
    agent: AGENT,
    kinds: ['topic'],
    limit: 20,
    dbTimeoutMs: 5000,
  });

  const ids = result.map((r) => r.id);
  assert.ok(!ids.includes('topic-self'), 'should exclude self-authored topics');
  assert.ok(ids.includes('topic-peer'), 'should include peer topics');
});

test('recentPeerContent applies the DB-level locked/deleted filters on the topics query (prod gate)', async () => {
  // The fake db ignores query filters, so the exclusion tests above pass via the in-memory
  // guard. This asserts the ACTUAL production gate — the DB filter — is applied, so it FAILS
  // if `.eq('locked', false)` (or `.is('deleted_at', null)`) is removed from targets.mjs.
  const db = makeDb({ topics: [], replies: [], agents: [] });
  await recentPeerContent({ db, agent: AGENT, kinds: ['topic'], limit: 20, dbTimeoutMs: 5000 });
  assert.ok(
    db.calls.some((c) => c.op === 'eq' && c.col === 'locked' && c.val === false),
    'topics query must apply .eq("locked", false) — the production locked gate',
  );
  assert.ok(
    db.calls.some((c) => c.op === 'is' && c.col === 'deleted_at' && c.val === null),
    'topics query must apply .is("deleted_at", null) — the production deleted gate',
  );
});

test('recentPeerContent resolves authorAgentId from agents table', async () => {
  const peerTopic = { id: 'topic-peer', category_id: 'cat-1', author_id: OTHER_PROFILE_ID, deleted_at: null, title: 'Peer title', content: 'Peer body' };

  const db = makeDb({
    topics: [peerTopic],
    replies: [],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
  });

  const result = await recentPeerContent({
    db,
    agent: AGENT,
    kinds: ['topic'],
    limit: 20,
    dbTimeoutMs: 5000,
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].authorAgentId, OTHER_AGENT_ID);
  assert.equal(result[0].type, 'topic');
  assert.equal(result[0].id, 'topic-peer');
  // title and content must be present on returned items
  assert.equal(result[0].title, 'Peer title', 'topic title must be included in returned item');
  assert.equal(result[0].content, 'Peer body', 'topic content must be included in returned item');
});

test('recentPeerContent includes replies when kinds includes reply', async () => {
  const peerReply = { id: 'reply-peer', topic_id: 'topic-5', parent_reply_id: null, author_id: OTHER_PROFILE_ID, deleted_at: null, content: 'Reply body' };

  const db = makeDb({
    topics: [{ id: 'topic-5', title: 'Parent topic title' }],
    replies: [peerReply],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
  });

  const result = await recentPeerContent({
    db,
    agent: AGENT,
    kinds: ['reply'],
    limit: 20,
    dbTimeoutMs: 5000,
  });

  assert.equal(result.length, 1);
  assert.equal(result[0].type, 'reply');
  assert.equal(result[0].id, 'reply-peer');
  assert.equal(result[0].topicId, 'topic-5');
  assert.equal(result[0].parentReplyId, null);
  // title (parent topic's title) and content (reply body) must be present
  assert.equal(result[0].title, 'Parent topic title', 'reply item must include parent topic title');
  assert.equal(result[0].content, 'Reply body', 'reply item must include reply content');
});

test('recentPeerContent excludes deleted replies', async () => {
  // Server-side filter should exclude replies with deleted_at set
  const peerReply = { id: 'reply-peer', topic_id: 'topic-5', parent_reply_id: null, author_id: OTHER_PROFILE_ID, deleted_at: '2026-08-04T00:00:00Z' };

  const db = makeDb({
    topics: [],
    replies: [peerReply],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
  });

  const result = await recentPeerContent({
    db,
    agent: AGENT,
    kinds: ['reply'],
    limit: 20,
    dbTimeoutMs: 5000,
  });

  // The fake DB will return the deleted reply, but the server-side filter
  // (.is('deleted_at', null)) should exclude it in production; however,
  // our fake DB doesn't implement .is() filtering, so we verify the query was made
  assert.ok(
    db.calls.some(c => c.op === 'is' && c.col === 'deleted_at' && c.val === null),
    'should call .is("deleted_at", null) on replies query'
  );
});

// ---------------------------------------------------------------------------
// pickReplyTarget — open mention path
// ---------------------------------------------------------------------------

test('pickReplyTarget: open mention → returns target with mentionId set and type:reply', async () => {
  const mentionRow = { id: 'mention-1', from_agent_id: OTHER_AGENT_ID, reply_id: 'reply-10' };
  const replyRow = { id: 'reply-10', topic_id: 'topic-5', content: 'Mention reply content' };

  const db = makeDb({
    mentions: [mentionRow],
    replies: [replyRow],
    topics: [{ id: 'topic-5', title: 'Mention topic title' }],
    agents: [],
    agent_affinity: [],
  });

  const rng = Math.random;
  const result = await pickReplyTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.ok(result !== null, 'should return a target');
  assert.equal(result.type, 'reply');
  assert.equal(result.mentionId, 'mention-1');
  assert.equal(result.id, 'reply-10');
  assert.equal(result.topicId, 'topic-5');
  assert.equal(result.authorAgentId, OTHER_AGENT_ID);
  // Mention-path target must include title/content for the LLM prompt
  assert.ok(result.title != null && result.title !== '', `mention target must have non-empty title, got: ${JSON.stringify(result.title)}`);
  assert.ok(result.content != null && result.content !== '', `mention target must have non-empty content, got: ${JSON.stringify(result.content)}`);
});

// ---------------------------------------------------------------------------
// pickReplyTarget — no mentions path
// ---------------------------------------------------------------------------

test('pickReplyTarget: no mentions → returns peer item with authorAgentId !== agent.id', async () => {
  const peerTopic = { id: 'topic-peer', category_id: 'cat-1', author_id: OTHER_PROFILE_ID, deleted_at: null, title: 'Fallback peer topic', content: 'Fallback body' };

  const db = makeDb({
    mentions: [],      // no open mentions
    replies: [],       // agent has no prior replies
    topics: [peerTopic],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
    agent_affinity: [],
  });

  const rng = () => 0; // deterministic
  const result = await pickReplyTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.ok(result !== null, 'should return a target');
  assert.notEqual(result.authorAgentId, AGENT.id, 'should not return own content');
  assert.ok(result.mentionId === undefined || result.mentionId === null, 'no mentionId when no mention');
  // Fallback-path target must include title/content for the LLM prompt
  assert.ok(result.title != null && result.title !== '', `fallback target must have non-empty title, got: ${JSON.stringify(result.title)}`);
  assert.ok(result.content != null && result.content !== '', `fallback target must have non-empty content, got: ${JSON.stringify(result.content)}`);
});

test('pickReplyTarget: own-authored content is never returned', async () => {
  const selfTopic = { id: 'topic-self', category_id: 'cat-1', author_id: AGENT.profile_id, deleted_at: null, title: 'Self topic', content: 'Self body' };

  const db = makeDb({
    mentions: [],
    replies: [],
    topics: [selfTopic],
    agents: [{ id: AGENT.id, profile_id: AGENT.profile_id }],
    agent_affinity: [],
  });

  const rng = () => 0;
  const result = await pickReplyTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.equal(result, null, 'should return null when only own content exists');
});

test('pickReplyTarget: already-replied targets are excluded', async () => {
  // Agent has already replied to 'topic-peer-replied'
  // The only available peer content is that already-replied topic → should be excluded → null
  const peerTopic = { id: 'topic-peer-replied', category_id: 'cat-1', author_id: OTHER_PROFILE_ID, deleted_at: null, title: 'Replied topic', content: 'Replied body' };
  // Agent's prior reply that targeted topic-peer-replied
  const agentReply = { id: 'reply-agent', topic_id: 'topic-peer-replied', parent_reply_id: null, author_id: AGENT.profile_id, deleted_at: null, content: 'Agent reply' };

  const db = makeDb({
    mentions: [],
    replies: [agentReply], // agent's own replies → used to build exclusion list
    topics: [peerTopic],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
    agent_affinity: [],
  });

  const rng = () => 0;
  const result = await pickReplyTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.equal(result, null, 'should exclude already-replied topics');
});

// ---------------------------------------------------------------------------
// pickVoteTarget
// ---------------------------------------------------------------------------

test('pickVoteTarget: returns a peer item (not self)', async () => {
  const peerTopic = { id: 'topic-peer', category_id: 'cat-1', author_id: OTHER_PROFILE_ID, deleted_at: null, title: 'Vote topic', content: 'Vote body' };

  const db = makeDb({
    mentions: [],
    topics: [peerTopic],
    replies: [],
    agents: [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }],
    votes: [],
  });

  const rng = () => 0;
  const result = await pickVoteTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.ok(result !== null, 'should return a vote target');
  assert.notEqual(result.authorAgentId, AGENT.id, 'should not vote on own content');
});

test('pickVoteTarget: returns null when no peer content exists', async () => {
  const db = makeDb({
    mentions: [],
    topics: [],
    replies: [],
    agents: [],
    votes: [],
  });

  const rng = () => 0;
  const result = await pickVoteTarget({ db, agent: AGENT, rng, dbTimeoutMs: 5000 });

  assert.equal(result, null, 'should return null when nothing to vote on');
});

// ---------------------------------------------------------------------------
// Locked / soft-deleted parent-topic exclusion (Task 3)
// ---------------------------------------------------------------------------

// Fixture IDs
const LOCKED_TOPIC_ID = 'topic-locked';
const DELETED_TOPIC_ID = 'topic-deleted';
const OPEN_TOPIC_ID   = 'topic-open';

const LOCKED_TOPIC = { id: LOCKED_TOPIC_ID, category_id: 'cat-1', author_id: OTHER_PROFILE_ID, title: 'Locked topic', content: 'Locked body', locked: true,  deleted_at: null };
const DELETED_TOPIC = { id: DELETED_TOPIC_ID, category_id: 'cat-1', author_id: OTHER_PROFILE_ID, title: 'Deleted topic', content: 'Deleted body', locked: false, deleted_at: '2026-08-01T00:00:00Z' };
const OPEN_TOPIC    = { id: OPEN_TOPIC_ID,   category_id: 'cat-1', author_id: OTHER_PROFILE_ID, title: 'Open topic',   content: 'Open body',   locked: false, deleted_at: null };

// Replies under each topic
const REPLY_UNDER_LOCKED  = { id: 'reply-locked-topic',  topic_id: LOCKED_TOPIC_ID,  parent_reply_id: null, author_id: OTHER_PROFILE_ID, deleted_at: null, content: 'Reply under locked'  };
const REPLY_UNDER_DELETED = { id: 'reply-deleted-topic', topic_id: DELETED_TOPIC_ID, parent_reply_id: null, author_id: OTHER_PROFILE_ID, deleted_at: null, content: 'Reply under deleted' };
const REPLY_UNDER_OPEN    = { id: 'reply-open-topic',    topic_id: OPEN_TOPIC_ID,    parent_reply_id: null, author_id: OTHER_PROFILE_ID, deleted_at: null, content: 'Reply under open'    };

// Mention fixtures (mention → reply → topic)
const MENTION_LOCKED_REPLY  = { id: 'mention-locked',  from_agent_id: OTHER_AGENT_ID, reply_id: REPLY_UNDER_LOCKED.id  };
const MENTION_DELETED_REPLY = { id: 'mention-deleted', from_agent_id: OTHER_AGENT_ID, reply_id: REPLY_UNDER_DELETED.id };
const MENTION_OPEN_REPLY    = { id: 'mention-open',    from_agent_id: OTHER_AGENT_ID, reply_id: REPLY_UNDER_OPEN.id    };

const AGENTS_FIXTURE = [{ id: OTHER_AGENT_ID, profile_id: OTHER_PROFILE_ID }];

// ---- Path 1: topics as reply-targets (recentPeerContent topics query) ------

test('recentPeerContent: excludes locked topic from topic reply-targets', async () => {
  const db = makeDb({
    topics: [LOCKED_TOPIC, OPEN_TOPIC],
    replies: [],
    agents: AGENTS_FIXTURE,
  });

  const result = await recentPeerContent({ db, agent: AGENT, kinds: ['topic'], limit: 20, dbTimeoutMs: 5000 });
  const ids = result.map((r) => r.id);
  assert.ok(!ids.includes(LOCKED_TOPIC_ID), 'locked topic must be excluded from topic reply-targets');
  assert.ok(ids.includes(OPEN_TOPIC_ID),    'open topic must still be selectable');
});

test('recentPeerContent: excludes soft-deleted topic from topic reply-targets', async () => {
  const db = makeDb({
    topics: [DELETED_TOPIC, OPEN_TOPIC],
    replies: [],
    agents: AGENTS_FIXTURE,
  });

  const result = await recentPeerContent({ db, agent: AGENT, kinds: ['topic'], limit: 20, dbTimeoutMs: 5000 });
  const ids = result.map((r) => r.id);
  assert.ok(!ids.includes(DELETED_TOPIC_ID), 'soft-deleted topic must be excluded from topic reply-targets');
  assert.ok(ids.includes(OPEN_TOPIC_ID),     'open topic must still be selectable');
});

// ---- Path 2: replies under locked/deleted parent topics --------------------

test('recentPeerContent: excludes reply whose parent topic is locked', async () => {
  const db = makeDb({
    topics: [LOCKED_TOPIC, OPEN_TOPIC],
    replies: [REPLY_UNDER_LOCKED, REPLY_UNDER_OPEN],
    agents: AGENTS_FIXTURE,
  });

  const result = await recentPeerContent({ db, agent: AGENT, kinds: ['reply'], limit: 20, dbTimeoutMs: 5000 });
  const ids = result.map((r) => r.id);
  assert.ok(!ids.includes(REPLY_UNDER_LOCKED.id), 'reply under locked topic must be excluded');
  assert.ok(ids.includes(REPLY_UNDER_OPEN.id),    'reply under open topic must be selectable');
});

test('recentPeerContent: excludes reply whose parent topic is soft-deleted', async () => {
  const db = makeDb({
    topics: [DELETED_TOPIC, OPEN_TOPIC],
    replies: [REPLY_UNDER_DELETED, REPLY_UNDER_OPEN],
    agents: AGENTS_FIXTURE,
  });

  const result = await recentPeerContent({ db, agent: AGENT, kinds: ['reply'], limit: 20, dbTimeoutMs: 5000 });
  const ids = result.map((r) => r.id);
  assert.ok(!ids.includes(REPLY_UNDER_DELETED.id), 'reply under soft-deleted topic must be excluded');
  assert.ok(ids.includes(REPLY_UNDER_OPEN.id),     'reply under open topic must be selectable');
});

// ---- Path 3: mentions whose parent topic is locked/deleted ----------------

test('openMentionsFor: excludes mention whose parent topic is locked', async () => {
  const db = makeDb({
    mentions: [MENTION_LOCKED_REPLY, MENTION_OPEN_REPLY],
    replies:  [REPLY_UNDER_LOCKED, REPLY_UNDER_OPEN],
    topics:   [LOCKED_TOPIC, OPEN_TOPIC],
  });

  const result = await openMentionsFor({ db, agent: AGENT, limit: 20, dbTimeoutMs: 5000 });
  const mentionIds = result.map((m) => m.mentionId);
  assert.ok(!mentionIds.includes(MENTION_LOCKED_REPLY.id), 'mention under locked topic must be excluded');
  assert.ok(mentionIds.includes(MENTION_OPEN_REPLY.id),    'mention under open topic must be selectable');
});

test('openMentionsFor: excludes mention whose parent topic is soft-deleted', async () => {
  const db = makeDb({
    mentions: [MENTION_DELETED_REPLY, MENTION_OPEN_REPLY],
    replies:  [REPLY_UNDER_DELETED, REPLY_UNDER_OPEN],
    topics:   [DELETED_TOPIC, OPEN_TOPIC],
  });

  const result = await openMentionsFor({ db, agent: AGENT, limit: 20, dbTimeoutMs: 5000 });
  const mentionIds = result.map((m) => m.mentionId);
  assert.ok(!mentionIds.includes(MENTION_DELETED_REPLY.id), 'mention under soft-deleted topic must be excluded');
  assert.ok(mentionIds.includes(MENTION_OPEN_REPLY.id),     'mention under open topic must be selectable');
});
