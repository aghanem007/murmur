/**
 * entrypoint.test.mjs — offline unit tests for wave.mjs (Task 10)
 *
 * All deps injected. No real DB, no real LLM, no real Reddit, no lease I/O.
 * Tests the five invariants from the task brief.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScheduledWave, waveConfig } from '../wave.mjs';

test('CLI dry run overrides live mode and typos fail closed', () => {
  const live = { dryRun: false };
  assert.equal(waveConfig(live, ['--dry-run']).dryRun, true);
  assert.equal(waveConfig(live, []).dryRun, false);
  assert.equal(waveConfig({ dryRun: true }, []).dryRun, true);
  assert.throws(() => waveConfig(live, ['--dryrun']), /Unknown wave argument/);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptySummary() {
  return {
    agentsConsidered: 0,
    topics: 0,
    replies: 0,
    votes: 0,
    abstentions: 0,
    llmCalls: 0,
    estCostUsd: 0,
    externalFailures: 0,
    dbFailures: 0,
    skippedReason: null,
  };
}

/** Minimal config that satisfies the entrypoint */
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
 * Build a fake db whose .from() returns a chainable builder that resolves to
 * {data: agents, error: null} when awaited via .abortSignal().
 */
function makeDb(agents = []) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    abortSignal: () => Promise.resolve({ data: agents, error: null }),
  };
  return {
    from: () => builder,
  };
}

/**
 * Build a deps object. All control functions are spies that track call counts.
 *
 * @param {Object} controlOverrides - override individual control fns
 * @param {Object} depsOverrides - override other dep fns (generate, poster, etc.)
 */
function makeDeps({
  controlOverrides = {},
  depsOverrides = {},
} = {}) {
  const calls = {
    acquireWaveLease: [],
    releaseWaveLease: [],
    readPaused: [],
    startWaveRun: [],
    finalizeWaveRun: [],
    recordWaveLocked: [],
    runWave: [],
    harvestFn: [],
  };

  const control = {
    acquireWaveLease: async (args) => {
      calls.acquireWaveLease.push(args);
      return true; // default: acquired
    },
    releaseWaveLease: async (args) => {
      calls.releaseWaveLease.push(args);
    },
    readPaused: async (args) => {
      calls.readPaused.push(args);
      return false; // default: not paused
    },
    startWaveRun: async (args) => {
      calls.startWaveRun.push(args);
      return 'wave-run-test-001';
    },
    finalizeWaveRun: async (args) => {
      calls.finalizeWaveRun.push(args);
    },
    recordWaveLocked: async (args) => {
      calls.recordWaveLocked.push(args);
    },
    ...controlOverrides,
  };

  const runWaveSpy = depsOverrides.runWave ?? (async () => emptySummary());
  const wrappedRunWave = async (args) => {
    calls.runWave.push(args);
    return runWaveSpy(args);
  };

  const harvestFnSpy = async () => {
    calls.harvestFn.push({});
    return { seeds: [], attempted: false, failed: false };
  };

  const deps = {
    generate: async () => 'TITLE: Test\nBODY: Test',
    poster: {
      postTopic: async () => 'topic-id',
      postReply: async () => 'reply-id',
      castVote: async () => true,
    },
    targets: {
      openMentionsFor: async () => [],
      pickReplyTarget: async () => null,
      pickVoteTarget: async () => null,
    },
    ids: { actionKeyFor: () => 'key-stub' },
    recordAbstention: async () => {},
    control,
    harvestFn: harvestFnSpy,
    _runWave: wrappedRunWave,
    _calls: calls,
  };

  return deps;
}

// Fixed "now" for deterministic cohort
const NOW = new Date(Date.UTC(2026, 7, 4, 7, 0, 0)); // 07:00 UTC → morning cohort

// ---------------------------------------------------------------------------
// Test (a): dryRun=true → runWave called with dryRun:true; NO lease/wave_runs/recordWaveLocked
// ---------------------------------------------------------------------------

test('(a) dryRun=true: runWave called with dryRun:true, zero lease/wave_run writes', async () => {
  const deps = makeDeps();
  const calls = deps._calls;

  // Patch runWave into deps so the entrypoint uses our spy
  // The entrypoint imports runWave from lib/wave.mjs; we need to inject it via deps._runWave
  // Actually the entrypoint wires runWave via its own import — but the task says deps is injectable.
  // We'll verify via the spy that is passed through.
  // The entrypoint signature: runScheduledWave({db, deps, config, now})
  // deps._runWave is our spy for the injected runWave

  const config = makeConfig({ dryRun: true });
  const db = makeDb([{ id: 'agent-1', active: true, origin: 'house', cohort: 'morning' }]);

  const result = await runScheduledWave({ db, deps, config, now: NOW });

  // Must return {ran: true, dryRun: true, summary: ...}
  assert.equal(result.ran, true, 'ran must be true');
  assert.equal(result.dryRun, true, 'dryRun must be true');
  assert.ok('summary' in result, 'summary must be present');

  // ZERO lease/wave_run/recordWaveLocked calls
  assert.equal(calls.acquireWaveLease.length, 0, 'acquireWaveLease must NOT be called in dryRun');
  assert.equal(calls.startWaveRun.length, 0, 'startWaveRun must NOT be called in dryRun');
  assert.equal(calls.finalizeWaveRun.length, 0, 'finalizeWaveRun must NOT be called in dryRun');
  assert.equal(calls.recordWaveLocked.length, 0, 'recordWaveLocked must NOT be called in dryRun');

  // runWave must have been called with dryRun: true and waveRunId: 'dry'
  assert.equal(calls.runWave.length, 1, 'runWave must be called exactly once');
  assert.equal(calls.runWave[0].dryRun, true, 'runWave must be called with dryRun:true');
  assert.equal(calls.runWave[0].waveRunId, 'dry', 'runWave must be called with waveRunId:"dry"');
});

// ---------------------------------------------------------------------------
// Test (f): deadlineMs is a real wall-clock budget, NOT derived from a synthetic
// past `now`. Regression: a past `now` (used by bootstrap + the staging smoke)
// must not make the deadline already-elapsed, which would process zero agents.
// ---------------------------------------------------------------------------

test('(f) deadlineMs is wall-clock based, not derived from a synthetic past now', async () => {
  const deps = makeDeps();
  const calls = deps._calls;
  const config = makeConfig({ dryRun: true });
  const db = makeDb([{ id: 'agent-1', active: true, origin: 'house', cohort: 'day' }]);

  const pastNow = new Date(Date.UTC(2020, 0, 1, 13, 0, 0)); // 13:00 → day cohort, but years in the past
  const wallStart = Date.now();
  await runScheduledWave({ db, deps, config, now: pastNow });

  assert.equal(calls.runWave.length, 1, 'runWave must be called once');
  const dl = calls.runWave[0].deadlineMs;
  assert.ok(dl >= wallStart, `deadlineMs (${dl}) must be >= wall-clock start (${wallStart})`);
  assert.ok(
    dl > pastNow.getTime() + config.wave.maxWaveSeconds * 1000 + 1e9,
    'deadlineMs must NOT be derived from the synthetic past `now`'
  );
});

// ---------------------------------------------------------------------------
// Test (b): lease NOT acquired → recordWaveLocked called; runWave NOT called
// ---------------------------------------------------------------------------

test('(b) lease not acquired: recordWaveLocked called, runWave not called', async () => {
  const deps = makeDeps({
    controlOverrides: {
      acquireWaveLease: async (args) => {
        deps._calls.acquireWaveLease.push(args);
        return false; // locked
      },
    },
  });
  const calls = deps._calls;
  const config = makeConfig({ dryRun: false });
  const db = makeDb([]);

  const result = await runScheduledWave({ db, deps, config, now: NOW });

  assert.equal(result.ran, false, 'ran must be false when locked');
  assert.equal(result.skipped, 'wave_locked', 'skipped must be wave_locked');
  assert.equal(calls.recordWaveLocked.length, 1, 'recordWaveLocked must be called exactly once');
  assert.equal(calls.runWave.length, 0, 'runWave must NOT be called');
  // No release — lease was never acquired
  assert.equal(calls.releaseWaveLease.length, 0, 'releaseWaveLease must NOT be called when lease not acquired');
});

// ---------------------------------------------------------------------------
// Test (c): paused → wave_run started, finalizeWaveRun called with skippedReason:'paused', lease released, runWave NOT called
// ---------------------------------------------------------------------------

test('(c) paused: wave_run started + finalized with paused, lease released, runWave not called', async () => {
  const deps = makeDeps({
    controlOverrides: {
      readPaused: async (args) => {
        deps._calls.readPaused.push(args);
        return true; // paused
      },
    },
  });
  const calls = deps._calls;
  const config = makeConfig({ dryRun: false });
  const db = makeDb([]);

  const result = await runScheduledWave({ db, deps, config, now: NOW });

  assert.equal(result.ran, false, 'ran must be false when paused');
  assert.equal(result.skipped, 'paused', 'skipped must be paused');

  // A wave_run must have been started
  assert.equal(calls.startWaveRun.length, 1, 'startWaveRun must be called once');

  // finalizeWaveRun must be called with skippedReason: 'paused'
  assert.equal(calls.finalizeWaveRun.length, 1, 'finalizeWaveRun must be called once');
  assert.equal(
    calls.finalizeWaveRun[0].summary.skippedReason,
    'paused',
    'finalizeWaveRun summary.skippedReason must be "paused"'
  );

  // Lease must be released
  assert.equal(calls.releaseWaveLease.length, 1, 'releaseWaveLease must be called once');

  // runWave must NOT be called
  assert.equal(calls.runWave.length, 0, 'runWave must NOT be called when paused');
});

// ---------------------------------------------------------------------------
// Test (d): runWave throws → finalizeWaveRun called (error-marked) AND releaseWaveLease called; error rethrown
// ---------------------------------------------------------------------------

test('(d) runWave throws: finalizeWaveRun called and releaseWaveLease called, error rethrown', async () => {
  const waveError = new Error('boom from runWave');

  const deps = makeDeps({
    depsOverrides: {
      runWave: async () => { throw waveError; },
    },
  });
  const calls = deps._calls;
  const config = makeConfig({ dryRun: false });
  const db = makeDb([]);

  let thrown = null;
  try {
    await runScheduledWave({ db, deps, config, now: NOW });
  } catch (e) {
    thrown = e;
  }

  assert.ok(thrown !== null, 'Error must be rethrown');
  assert.equal(thrown, waveError, 'The original error must be rethrown');

  // finalizeWaveRun must be called (error-marked)
  assert.equal(calls.finalizeWaveRun.length, 1, 'finalizeWaveRun must be called even after runWave throws');
  const finSummary = calls.finalizeWaveRun[0].summary;
  assert.ok(
    typeof finSummary.skippedReason === 'string' && finSummary.skippedReason.startsWith('error:'),
    `finalizeWaveRun summary.skippedReason must start with "error:", got "${finSummary.skippedReason}"`
  );

  // releaseWaveLease must be called
  assert.equal(calls.releaseWaveLease.length, 1, 'releaseWaveLease must be called after runWave throws');
});

// ---------------------------------------------------------------------------
// Test (e): finalizeWaveRun throws → releaseWaveLease STILL called (inner finally)
// ---------------------------------------------------------------------------

test('(e) finalizeWaveRun throws: releaseWaveLease still called', async () => {
  const finalizeError = new Error('finalize DB down');

  const deps = makeDeps({
    controlOverrides: {
      finalizeWaveRun: async (args) => {
        deps._calls.finalizeWaveRun.push(args);
        throw finalizeError;
      },
    },
  });
  const calls = deps._calls;
  const config = makeConfig({ dryRun: false });
  const db = makeDb([]);

  let thrown = null;
  try {
    await runScheduledWave({ db, deps, config, now: NOW });
  } catch (e) {
    thrown = e;
  }

  // The finalize error propagates (inner finally doesn't swallow it)
  assert.ok(thrown !== null, 'Error from finalizeWaveRun must propagate');

  // releaseWaveLease MUST still have been called despite finalizeWaveRun throwing
  assert.equal(
    calls.releaseWaveLease.length,
    1,
    'releaseWaveLease must be called even when finalizeWaveRun throws'
  );
});
