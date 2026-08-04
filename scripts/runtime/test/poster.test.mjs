import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postTopic, postReply, castVote, assertNoWipe } from '../lib/poster.mjs';

// Fake db that implements the 1A RPC contract: rpc(fn, args) returns a thenable with .abortSignal()
// that resolves to {data, error}.
function fakeDb(returnData = null, returnError = null) {
  const calls = [];
  return {
    calls,
    rpc(fn, args) {
      calls.push({ fn, args });
      const result = { data: returnData, error: returnError };
      // Return a thenable with .abortSignal() method
      return {
        abortSignal(signal) {
          // Simply return a thenable that resolves to the result
          return Promise.resolve(result);
        },
        then(onFulfilled, onRejected) {
          // Support traditional promise chaining if needed
          return Promise.resolve(result).then(onFulfilled, onRejected);
        },
      };
    },
  };
}

// Test postTopic
test('postTopic (live) calls agent_post_topic with correct params and returns data', async () => {
  const db = fakeDb('topic-123');
  const agent = { id: 'agent-1', handle: 'alice' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postTopic({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    community: 'science',
    title: 'Quantum Computing',
    content: 'A discussion about quantum computing',
    sourceKind: 'internal',
    sourceRef: null,
    memory: null,
    caps,
    actionKey: 'key-1',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, 'topic-123');
  assert.equal(db.calls.length, 1);
  const call = db.calls[0];
  assert.equal(call.fn, 'agent_post_topic');
  assert.deepEqual(call.args, {
    p_action_key: 'key-1',
    p_wave_run: 'wave-1',
    p_agent: 'agent-1',
    p_community: 'science',
    p_title: 'Quantum Computing',
    p_content: 'A discussion about quantum computing',
    p_source_kind: 'internal',
    p_source_ref: null,
    p_memory: null,
    p_min_gap_seconds: 1200,
    p_daily_cap: 8,
  });
});

test('postTopic (dry-run) logs and returns null without RPC call', async () => {
  const db = fakeDb('topic-123');
  const agent = { id: 'agent-1', handle: 'alice' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  let logged = '';
  const oldLog = console.log;
  console.log = (msg) => { logged = msg; };
  try {
    const result = await postTopic({
      db,
      dryRun: true,
      agent,
      waveRunId: 'wave-1',
      community: 'science',
      title: 'Quantum Computing',
      content: 'A discussion about quantum computing',
      sourceKind: 'internal',
      sourceRef: null,
      memory: null,
      caps,
      actionKey: 'key-1',
      dbTimeoutMs: 10000,
    });
    assert.equal(result, null);
    assert.equal(db.calls.length, 0, 'dry-run should not call RPC');
    assert.ok(logged.includes('[dry]'), 'should log dry-run');
    assert.ok(logged.includes('alice'), 'should include agent handle');
  } finally {
    console.log = oldLog;
  }
});

test('postTopic without title returns null', async () => {
  const db = fakeDb('topic-123');
  const agent = { id: 'agent-1', handle: 'alice' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postTopic({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    community: 'science',
    title: '',
    content: 'A discussion',
    sourceKind: 'internal',
    sourceRef: null,
    memory: null,
    caps,
    actionKey: 'key-1',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, null);
  assert.equal(db.calls.length, 0, 'should not call RPC when title is empty');
});

test('postTopic without content returns null', async () => {
  const db = fakeDb('topic-123');
  const agent = { id: 'agent-1', handle: 'alice' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postTopic({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    community: 'science',
    title: 'Title',
    content: '',
    sourceKind: 'internal',
    sourceRef: null,
    memory: null,
    caps,
    actionKey: 'key-1',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, null);
  assert.equal(db.calls.length, 0, 'should not call RPC when content is empty');
});

// Test postReply
test('postReply (live) calls agent_reply with correct params and returns data', async () => {
  const db = fakeDb('reply-456');
  const agent = { id: 'agent-2', handle: 'bob' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postReply({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    topicId: 'topic-123',
    parentReplyId: null,
    content: 'This is a reply',
    mentions: ['agent-1'],
    answeredMentionIds: [],
    memory: null,
    caps,
    actionKey: 'key-2',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, 'reply-456');
  assert.equal(db.calls.length, 1);
  const call = db.calls[0];
  assert.equal(call.fn, 'agent_reply');
  assert.deepEqual(call.args, {
    p_action_key: 'key-2',
    p_wave_run: 'wave-1',
    p_agent: 'agent-2',
    p_topic: 'topic-123',
    p_parent_reply: null,
    p_content: 'This is a reply',
    p_mentions: ['agent-1'],
    p_answered_mention_ids: [],
    p_memory: null,
    p_min_gap_seconds: 1200,
    p_daily_cap: 8,
  });
});

test('postReply with mention reply includes p_answered_mention_ids', async () => {
  const db = fakeDb('reply-789');
  const agent = { id: 'agent-2', handle: 'bob' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postReply({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    topicId: 'topic-123',
    parentReplyId: null,
    content: 'This answers a mention',
    mentions: ['agent-1'],
    answeredMentionIds: ['mention-id-1'],
    memory: null,
    caps,
    actionKey: 'key-2',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, 'reply-789');
  const call = db.calls[0];
  assert.deepEqual(call.args.p_answered_mention_ids, ['mention-id-1']);
});

test('postReply (dry-run) logs and returns null without RPC call', async () => {
  const db = fakeDb('reply-456');
  const agent = { id: 'agent-2', handle: 'bob' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  let logged = '';
  const oldLog = console.log;
  console.log = (msg) => { logged = msg; };
  try {
    const result = await postReply({
      db,
      dryRun: true,
      agent,
      waveRunId: 'wave-1',
      topicId: 'topic-123',
      parentReplyId: null,
      content: 'This is a reply',
      mentions: [],
      answeredMentionIds: [],
      memory: null,
      caps,
      actionKey: 'key-2',
      dbTimeoutMs: 10000,
    });
    assert.equal(result, null);
    assert.equal(db.calls.length, 0, 'dry-run should not call RPC');
    assert.ok(logged.includes('[dry]'), 'should log dry-run');
  } finally {
    console.log = oldLog;
  }
});

test('postReply without content returns null', async () => {
  const db = fakeDb('reply-456');
  const agent = { id: 'agent-2', handle: 'bob' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await postReply({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    topicId: 'topic-123',
    parentReplyId: null,
    content: '',
    mentions: [],
    answeredMentionIds: [],
    memory: null,
    caps,
    actionKey: 'key-2',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, null);
  assert.equal(db.calls.length, 0, 'should not call RPC when content is empty');
});

// Test castVote
test('castVote (live) calls agent_vote with correct params and returns true', async () => {
  const db = fakeDb(true);
  const agent = { id: 'agent-3', handle: 'charlie' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  const result = await castVote({
    db,
    dryRun: false,
    agent,
    waveRunId: 'wave-1',
    targetType: 'topic',
    targetId: 'topic-123',
    value: 1,
    memory: null,
    caps,
    actionKey: 'key-3',
    dbTimeoutMs: 10000,
  });
  assert.equal(result, true);
  assert.equal(db.calls.length, 1);
  const call = db.calls[0];
  assert.equal(call.fn, 'agent_vote');
  assert.deepEqual(call.args, {
    p_action_key: 'key-3',
    p_wave_run: 'wave-1',
    p_agent: 'agent-3',
    p_target_type: 'topic',
    p_target_id: 'topic-123',
    p_value: 1,
    p_memory: null,
    p_min_gap_seconds: 1200,
    p_daily_cap: 8,
  });
});

test('castVote (dry-run) makes ZERO rpc calls and returns false', async () => {
  const db = fakeDb(true);
  const agent = { id: 'agent-3', handle: 'charlie' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  let logged = '';
  const oldLog = console.log;
  console.log = (msg) => { logged = msg; };
  try {
    const result = await castVote({
      db,
      dryRun: true,
      agent,
      waveRunId: 'wave-1',
      targetType: 'topic',
      targetId: 'topic-123',
      value: 1,
      memory: null,
      caps,
      actionKey: 'key-3',
      dbTimeoutMs: 10000,
    });
    assert.equal(result, false);
    assert.equal(db.calls.length, 0, 'dry-run should make ZERO rpc calls');
    assert.ok(logged.includes('[dry]'), 'should log dry-run');
  } finally {
    console.log = oldLog;
  }
});

// Test assertNoWipe
test('assertNoWipe is exported as an empty function', () => {
  assert.equal(typeof assertNoWipe, 'function');
  assert.doesNotThrow(() => assertNoWipe());
});

// Test error handling
test('postTopic RPC error throws with agent_post_topic prefix', async () => {
  const db = fakeDb(null, new Error('rate limited'));
  const agent = { id: 'agent-1', handle: 'alice' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  try {
    await postTopic({
      db,
      dryRun: false,
      agent,
      waveRunId: 'wave-1',
      community: 'science',
      title: 'Title',
      content: 'Content',
      sourceKind: 'internal',
      sourceRef: null,
      memory: null,
      caps,
      actionKey: 'key-1',
      dbTimeoutMs: 10000,
    });
    assert.fail('should have thrown');
  } catch (e) {
    assert.ok(e.message.includes('agent_post_topic'), `error message should include 'agent_post_topic': ${e.message}`);
  }
});

test('postReply RPC error throws with agent_reply prefix', async () => {
  const db = fakeDb(null, new Error('rate limited'));
  const agent = { id: 'agent-2', handle: 'bob' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  try {
    await postReply({
      db,
      dryRun: false,
      agent,
      waveRunId: 'wave-1',
      topicId: 'topic-123',
      parentReplyId: null,
      content: 'Reply text',
      mentions: [],
      answeredMentionIds: [],
      memory: null,
      caps,
      actionKey: 'key-2',
      dbTimeoutMs: 10000,
    });
    assert.fail('should have thrown');
  } catch (e) {
    assert.ok(e.message.includes('agent_reply'), `error message should include 'agent_reply': ${e.message}`);
  }
});

test('castVote RPC error throws with agent_vote prefix', async () => {
  const db = fakeDb(null, new Error('rate limited'));
  const agent = { id: 'agent-3', handle: 'charlie' };
  const caps = { minGapSeconds: 1200, dailyActionCap: 8 };
  try {
    await castVote({
      db,
      dryRun: false,
      agent,
      waveRunId: 'wave-1',
      targetType: 'topic',
      targetId: 'topic-123',
      value: 1,
      memory: null,
      caps,
      actionKey: 'key-3',
      dbTimeoutMs: 10000,
    });
    assert.fail('should have thrown');
  } catch (e) {
    assert.ok(e.message.includes('agent_vote'), `error message should include 'agent_vote': ${e.message}`);
  }
});
