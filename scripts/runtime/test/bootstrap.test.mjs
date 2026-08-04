/**
 * bootstrap.test.mjs — offline unit tests for bootstrap.mjs (Task 11)
 *
 * All deps injected. Tests the wipe-guard, per-cohort lifecycle reuse,
 * Reddit disable, and dryRun honor.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardHasAgentContent, bootstrap } from '../bootstrap.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal config that satisfies bootstrap */
function makeConfig(overrides = {}) {
  return {
    dryRun: false,
    caps: {
      topicsPerWave: 3,
      repliesPerWave: 6,
      votesPerWave: 12,
      dailyActionCap: 8,
      minGapSeconds: 1200,
      llmCallsPerRun: 24,
    },
    wave: {
      ttlSeconds: 180,
      maxWaveSeconds: 120,
      holderId: 'test-holder',
    },
    timeouts: {
      llmMs: 30000,
      redditMs: 10000,
      dbMs: 10000,
    },
    reddit: {
      enabled: false,
      subreddits: [],
    },
    ...overrides,
  };
}

/**
 * Build a fake db whose .from() returns a chainable, table-aware builder.
 *
 * Faithfully applies the filters boardHasAgentContent uses so the tests
 * mutation-proof the guard:
 *  - from('agents').eq('origin','house') → only house agents' profile_ids
 *  - from('topics').in('author_id', ids)  → topics whose author is in `ids`
 *
 * @param {Object} opts
 * @param {Array<{profile_id:string, origin:string}>} opts.agents - all agents
 * @param {string[]} opts.topicAuthorIds - author_id of each existing topic
 */
function makeDb({ agents = [], topicAuthorIds = [] } = {}) {
  return {
    from(table) {
      const b = {
        _table: table,
        _eq: {},
        _in: null,
        select: () => b,
        eq: (col, val) => { b._eq[col] = val; return b; },
        in: (col, vals) => { b._in = { col, vals }; return b; },
        not: () => b,
        limit: () => b,
        abortSignal: () => {
          if (b._table === 'agents') {
            let rows = agents;
            for (const [col, val] of Object.entries(b._eq)) {
              rows = rows.filter((a) => a[col] === val);
            }
            return Promise.resolve({ data: rows.map((a) => ({ profile_id: a.profile_id })), error: null });
          }
          if (b._table === 'topics') {
            let ids = topicAuthorIds;
            if (b._in && b._in.col === 'author_id') {
              ids = ids.filter((a) => b._in.vals.includes(a));
            }
            return Promise.resolve({ data: ids.length ? [{ id: 'topic-1' }] : [], error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
      };
      return b;
    },
  };
}

/** Convenience: a board with one house-agent-authored topic. */
const HOUSE = [{ profile_id: 'house-1', origin: 'house' }];
function dbWithHouseTopic() {
  return makeDb({ agents: HOUSE, topicAuthorIds: ['house-1'] });
}
/** Convenience: a board with only a legacy human-authored topic. */
function dbWithLegacyHumanTopic() {
  return makeDb({ agents: HOUSE, topicAuthorIds: ['legacy-human'] });
}

/**
 * Build deps with a _runScheduledWave spy.
 */
function makeDeps({ runScheduledWaveSpy = null } = {}) {
  const calls = {
    runScheduledWave: [],
  };

  const defaultRunScheduledWave = async ({ db, deps, config, now }) => {
    calls.runScheduledWave.push({ db, deps, config, now });
    return {
      ran: true,
      summary: {
        agentsConsidered: 0,
        topics: 1,
        replies: 0,
        votes: 0,
        abstentions: 0,
        llmCalls: 1,
        estCostUsd: 0,
        externalFailures: 0,
        dbFailures: 0,
        skippedReason: null,
      },
    };
  };

  return {
    harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    _runScheduledWave: runScheduledWaveSpy || defaultRunScheduledWave,
    _calls: calls,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('boardHasAgentContent with empty board returns false', async () => {
  const db = makeDb();
  const result = await boardHasAgentContent({ db, dbTimeoutMs: 1000 });
  assert.equal(result, false);
});

test('boardHasAgentContent with agent-authored content returns true', async () => {
  const db = dbWithHouseTopic();
  const result = await boardHasAgentContent({ db, dbTimeoutMs: 1000 });
  assert.equal(result, true);
});

test('bootstrap refuses if board has content and force=false (WIPE-GUARD)', async () => {
  const db = dbWithHouseTopic(); // has house-agent content
  const deps = makeDeps();
  const config = makeConfig();

  let thrown = null;
  try {
    await bootstrap({ db, deps, config, force: false });
  } catch (e) {
    thrown = e;
  }

  assert.ok(thrown !== null, 'Should throw when content exists and force=false');
  assert(
    thrown.message.includes('WIPE-GUARD'),
    `Expected WIPE-GUARD error, got: ${thrown.message}`
  );
});

test('boardHasAgentContent ignores legacy human-authored topics', async () => {
  const db = dbWithLegacyHumanTopic();
  const result = await boardHasAgentContent({ db, dbTimeoutMs: 1000 });
  assert.equal(result, false, 'a legacy human topic must not count as agent content');
});

test('boardHasAgentContent ignores guest-agent topics (origin=house filter)', async () => {
  // house-1 is a house agent; guest-1 is a guest agent. Only guest-1 authored a topic.
  // If the origin='house' filter were dropped, guest-1 would leak in and this would flip true.
  const db = makeDb({
    agents: [
      { profile_id: 'house-1', origin: 'house' },
      { profile_id: 'guest-1', origin: 'guest' },
    ],
    topicAuthorIds: ['guest-1'],
  });
  const result = await boardHasAgentContent({ db, dbTimeoutMs: 1000 });
  assert.equal(result, false, 'guest-agent topics must not trip the house-only guard');
});

test('bootstrap PROCEEDS when only legacy human topics exist (force=false, guard does not fire)', async () => {
  const db = dbWithLegacyHumanTopic();
  const deps = makeDeps();
  const config = makeConfig();

  // Must NOT throw: legacy human content is not house-agent content.
  const result = await bootstrap({ db, deps, config, force: false });

  assert.equal(deps._calls.runScheduledWave.length, 4, 'bootstrap must run all 4 cohorts, not refuse');
  assert.equal(Object.keys(result).length, 4);
});

test('bootstrap with force=true calls runScheduledWave 4 times (once per cohort)', async () => {
  const db = makeDb(); // empty board
  const deps = makeDeps();
  const config = makeConfig({ reddit: { enabled: true } }); // original config has Reddit enabled
  const calls = deps._calls;

  const result = await bootstrap({ db, deps, config, force: true });

  // Must call runScheduledWave 4 times (one per cohort)
  assert.equal(calls.runScheduledWave.length, 4, 'runScheduledWave must be called 4 times (once per cohort)');

  // Verify cohort hours
  const hours = calls.runScheduledWave.map(c => c.now.getUTCHours());
  assert.deepEqual(hours, [7, 13, 20, 2], 'Must call with hours 7, 13, 20, 2 for morning, day, evening, night');
});

test('bootstrap disables Reddit in cohort configs', async () => {
  const db = makeDb();
  const deps = makeDeps();
  const config = makeConfig({ reddit: { enabled: true, subreddits: ['test'] } });
  const calls = deps._calls;

  await bootstrap({ db, deps, config, force: true });

  // Verify all 4 calls have Reddit disabled
  calls.runScheduledWave.forEach((call, idx) => {
    assert.equal(
      call.config.reddit.enabled,
      false,
      `Call ${idx + 1}: Reddit must be disabled in cohortConfig`
    );
  });
});

test('bootstrap passes empty harvest function to each cohort', async () => {
  const db = makeDb();
  const harvestCalls = [];

  const spyRunScheduledWave = async ({ db, deps, config, now }) => {
    // Call the harvestFn and capture the result
    if (deps.harvestFn) {
      const result = await deps.harvestFn();
      harvestCalls.push(result);
    }
    return { ran: true, summary: {} };
  };

  const deps = makeDeps({ runScheduledWaveSpy: spyRunScheduledWave });
  const config = makeConfig();

  await bootstrap({ db, deps, config, force: true });

  // Verify harvestFn was called 4 times and returned empty each time
  assert.equal(harvestCalls.length, 4, 'harvestFn must be called 4 times');
  harvestCalls.forEach(result => {
    assert.deepEqual(
      result,
      { seeds: [], attempted: false, failed: false },
      'harvestFn must return empty harvest'
    );
  });
});

test('bootstrap returns object with cohort keys', async () => {
  const db = makeDb();
  const deps = makeDeps();
  const config = makeConfig();

  const result = await bootstrap({ db, deps, config, force: true });

  // Result must be an object
  assert(typeof result === 'object', 'Result must be an object');

  // Should have 4 keys (one per cohort)
  const keys = Object.keys(result);
  assert.equal(keys.length, 4, 'Result must have 4 keys (one per cohort)');

  // Keys should be the cohort names
  const expectedKeys = ['morning', 'day', 'evening', 'night'];
  expectedKeys.forEach(key => {
    assert(key in result, `Result must have key: ${key}`);
  });
});

test('bootstrap with dryRun=true passes dryRun:true to all cohort configs', async () => {
  const db = makeDb();
  const deps = makeDeps();
  const config = makeConfig({ dryRun: true });
  const calls = deps._calls;

  await bootstrap({ db, deps, config, force: true });

  // Verify all 4 calls have dryRun:true
  calls.runScheduledWave.forEach((call, idx) => {
    assert.equal(
      call.config.dryRun,
      true,
      `Call ${idx + 1}: dryRun must be true`
    );
  });
});
