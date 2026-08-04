import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  acquireWaveLease,
  releaseWaveLease,
  readPaused,
  startWaveRun,
  finalizeWaveRun,
  recordWaveLocked,
  recordAbstention,
} from '../lib/runtime-control.mjs';

// Fake db builder for chainable queries with .abortSignal() support
function fakeBuilder(returnData = null, returnError = null, recordFn = null) {
  const result = { data: returnData, error: returnError };
  return {
    abortSignal(signal) {
      if (recordFn) recordFn('abortSignal', signal);
      // Return a thenable that resolves to the result
      return Promise.resolve(result);
    },
    then(onFulfilled, onRejected) {
      // Support traditional promise chaining if needed
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };
}

// Fake db with rpc and from methods
function fakeDb() {
  const rpcCalls = [];
  const fromCalls = [];
  let rpcReturnData = null;
  let rpcReturnError = null;
  let fromReturnData = null;
  let fromReturnError = null;
  let fromTableName = null;
  let fromChain = null;

  // Builder with abortSignal and chainable from methods
  function createChainableBuilder(returnData, returnError) {
    return {
      abortSignal(signal) {
        // Simply return a thenable that resolves to the result
        return Promise.resolve({ data: returnData, error: returnError });
      },
      then(onFulfilled, onRejected) {
        // Support traditional promise chaining if needed
        return Promise.resolve({ data: returnData, error: returnError }).then(onFulfilled, onRejected);
      },
      // Support chainable methods that can lead to abortSignal
      select(cols) {
        fromCalls.push({ method: 'select', cols });
        return this;
      },
      eq(col, val) {
        fromCalls.push({ method: 'eq', col, val });
        return this;
      },
      single() {
        fromCalls.push({ method: 'single' });
        return this; // Return self so abortSignal can be called
      },
      insert(row) {
        fromCalls.push({ method: 'insert', row });
        return this;
      },
      update(updates) {
        fromCalls.push({ method: 'update', updates });
        return this;
      },
    };
  }

  return {
    rpcCalls,
    fromCalls,
    setRpcReturn(data, error = null) {
      rpcReturnData = data;
      rpcReturnError = error;
    },
    setFromReturn(data, error = null) {
      fromReturnData = data;
      fromReturnError = error;
    },
    setFromTableName(name) {
      fromTableName = name;
    },
    setFromChain(chain) {
      fromChain = chain;
    },
    rpc(fn, args) {
      rpcCalls.push({ fn, args });
      return fakeBuilder(rpcReturnData, rpcReturnError);
    },
    from(tableName) {
      fromCalls.push({ tableName });
      // Return a chainable builder that supports all query methods and abortSignal
      return createChainableBuilder(fromReturnData, fromReturnError);
    },
  };
}

// ============ acquireWaveLease ============
test('acquireWaveLease calls rpc with correct args and returns boolean', async () => {
  const db = fakeDb();
  db.setRpcReturn(true);
  const result = await acquireWaveLease({ db, holder: 'holder-1', ttlSeconds: 180, dbTimeoutMs: 10000 });
  assert.equal(result, true);
  assert.equal(db.rpcCalls.length, 1);
  const call = db.rpcCalls[0];
  assert.equal(call.fn, 'acquire_wave_lease');
  assert.deepEqual(call.args, { p_holder: 'holder-1', p_ttl_seconds: 180 });
});

test('acquireWaveLease returns false when rpc returns false', async () => {
  const db = fakeDb();
  db.setRpcReturn(false);
  const result = await acquireWaveLease({ db, holder: 'holder-1', ttlSeconds: 180, dbTimeoutMs: 10000 });
  assert.equal(result, false);
});

test('acquireWaveLease throws on rpc error', async () => {
  const db = fakeDb();
  db.setRpcReturn(null, new Error('db error'));
  try {
    await acquireWaveLease({ db, holder: 'holder-1', ttlSeconds: 180, dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /db error/);
  }
});

// ============ releaseWaveLease ============
test('releaseWaveLease calls rpc with correct args', async () => {
  const db = fakeDb();
  db.setRpcReturn(true);
  await releaseWaveLease({ db, holder: 'holder-1', dbTimeoutMs: 10000 });
  assert.equal(db.rpcCalls.length, 1);
  const call = db.rpcCalls[0];
  assert.equal(call.fn, 'release_wave_lease');
  assert.deepEqual(call.args, { p_holder: 'holder-1' });
});

test('releaseWaveLease throws on rpc error', async () => {
  const db = fakeDb();
  db.setRpcReturn(null, new Error('release failed'));
  try {
    await releaseWaveLease({ db, holder: 'holder-1', dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /release failed/);
  }
});

// ============ readPaused ============
test('readPaused reads runtime_settings table directly (not RPC)', async () => {
  const db = fakeDb();
  db.setFromReturn({ paused: true });
  const result = await readPaused({ db, dbTimeoutMs: 10000 });
  assert.equal(result, true);
  // Assert that from() was called with 'runtime_settings' (not an RPC)
  assert.equal(db.fromCalls.length >= 1, true, 'should call from()');
  assert.equal(db.fromCalls[0].tableName, 'runtime_settings');
  assert.equal(db.rpcCalls.length, 0, 'should NOT call rpc (not get_runtime_status)');
});

test('readPaused returns false when paused is false', async () => {
  const db = fakeDb();
  db.setFromReturn({ paused: false });
  const result = await readPaused({ db, dbTimeoutMs: 10000 });
  assert.equal(result, false);
});

test('readPaused returns false when paused is undefined', async () => {
  const db = fakeDb();
  db.setFromReturn({}); // No paused field
  const result = await readPaused({ db, dbTimeoutMs: 10000 });
  assert.equal(result, false);
});

test('readPaused returns false when data is null', async () => {
  const db = fakeDb();
  db.setFromReturn(null);
  const result = await readPaused({ db, dbTimeoutMs: 10000 });
  assert.equal(result, false);
});

test('readPaused throws on select error', async () => {
  const db = fakeDb();
  db.setFromReturn(null, new Error('select failed'));
  try {
    await readPaused({ db, dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /select failed/);
  }
});

// ============ startWaveRun ============
test('startWaveRun inserts a wave_runs row and returns the id', async () => {
  const db = fakeDb();
  db.setFromReturn({ id: 'wave-run-123' });
  const result = await startWaveRun({ db, cohort: 'morning', dryRun: false, dbTimeoutMs: 10000 });
  assert.equal(result, 'wave-run-123');
  // Check that from('wave_runs') was called
  assert.equal(db.fromCalls[0].tableName, 'wave_runs');
  // Check that insert was called with correct structure
  const insertCall = db.fromCalls.find((c) => c.method === 'insert');
  assert.ok(insertCall, 'should call insert');
  assert.deepEqual(insertCall.row, { cohort: 'morning', dry_run: false });
});

test('startWaveRun throws on insert error', async () => {
  const db = fakeDb();
  db.setFromReturn(null, new Error('insert failed'));
  try {
    await startWaveRun({ db, cohort: 'morning', dryRun: false, dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /insert failed/);
  }
});

// ============ finalizeWaveRun ============
test('finalizeWaveRun updates wave_runs with summary and ended_at', async () => {
  const db = fakeDb();
  db.setFromReturn({});
  const summary = {
    agentsConsidered: 10,
    topics: 2,
    replies: 3,
    votes: 5,
    abstentions: 0,
    llmCalls: 10,
    estCostUsd: 0.15,
    externalFailures: 0,
    dbFailures: 0,
    skippedReason: null,
  };
  await finalizeWaveRun({ db, waveRunId: 'wave-run-123', summary, dbTimeoutMs: 10000 });
  assert.equal(db.fromCalls[0].tableName, 'wave_runs');
  const updateCall = db.fromCalls.find((c) => c.method === 'update');
  assert.ok(updateCall, 'should call update');
  assert.equal(updateCall.updates.agents_considered, 10);
  assert.equal(updateCall.updates.topics, 2);
  assert.equal(updateCall.updates.replies, 3);
  assert.equal(updateCall.updates.votes, 5);
  assert.equal(updateCall.updates.abstentions, 0);
  assert.equal(updateCall.updates.llm_calls, 10);
  assert.equal(updateCall.updates.est_cost_usd, 0.15);
  assert.equal(updateCall.updates.external_failures, 0);
  assert.equal(updateCall.updates.db_failures, 0);
  assert.equal(updateCall.updates.skipped_reason, null);
  assert.ok(updateCall.updates.ended_at, 'should set ended_at to ISO string');
});

test('finalizeWaveRun throws on update error', async () => {
  const db = fakeDb();
  db.setFromReturn(null, new Error('update failed'));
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
  try {
    await finalizeWaveRun({ db, waveRunId: 'wave-run-123', summary, dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /update failed/);
  }
});

// ============ recordWaveLocked ============
test('recordWaveLocked inserts a wave_runs row with skipped_reason=wave_locked', async () => {
  const db = fakeDb();
  db.setFromReturn({});
  await recordWaveLocked({ db, cohort: 'morning', dbTimeoutMs: 10000 });
  assert.equal(db.fromCalls[0].tableName, 'wave_runs');
  const insertCall = db.fromCalls.find((c) => c.method === 'insert');
  assert.ok(insertCall, 'should call insert');
  const row = insertCall.row;
  assert.equal(row.cohort, 'morning');
  assert.equal(row.dry_run, false);
  assert.equal(row.skipped_reason, 'wave_locked');
  assert.ok(row.ended_at, 'should set ended_at');
});

test('recordWaveLocked throws on insert error', async () => {
  const db = fakeDb();
  db.setFromReturn(null, new Error('insert failed'));
  try {
    await recordWaveLocked({ db, cohort: 'morning', dbTimeoutMs: 10000 });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /insert failed/);
  }
});

// ============ recordAbstention ============
test('recordAbstention inserts a wave_actions row with action=skip', async () => {
  const db = fakeDb();
  db.setFromReturn({});
  const agent = { id: 'agent-1' };
  await recordAbstention({
    db,
    waveRunId: 'wave-run-123',
    agent,
    reason: 'abstain',
    actionKey: 'key-1',
    dbTimeoutMs: 10000,
  });
  assert.equal(db.fromCalls[0].tableName, 'wave_actions');
  const insertCall = db.fromCalls.find((c) => c.method === 'insert');
  assert.ok(insertCall, 'should call insert');
  const row = insertCall.row;
  assert.deepEqual(row, {
    action_key: 'key-1',
    wave_run_id: 'wave-run-123',
    agent_id: 'agent-1',
    action: 'skip',
    reason_code: 'abstain',
  });
});

test('recordAbstention swallows Postgres 23505 (duplicate key) error', async () => {
  const db = fakeDb();
  const dupError = new Error('Duplicate key violation');
  dupError.code = '23505';
  db.setFromReturn(null, dupError);
  const agent = { id: 'agent-1' };
  // Should not throw
  await recordAbstention({
    db,
    waveRunId: 'wave-run-123',
    agent,
    reason: 'no_target',
    actionKey: 'key-1',
    dbTimeoutMs: 10000,
  });
});

test('recordAbstention rethrows other Postgres errors (not 23505)', async () => {
  const db = fakeDb();
  const otherError = new Error('Foreign key violation');
  otherError.code = '23502';
  db.setFromReturn(null, otherError);
  const agent = { id: 'agent-1' };
  try {
    await recordAbstention({
      db,
      waveRunId: 'wave-run-123',
      agent,
      reason: 'abstain',
      actionKey: 'key-1',
      dbTimeoutMs: 10000,
    });
    assert.fail('should have thrown for non-23505 error');
  } catch (e) {
    assert.match(e.message, /Foreign key violation/);
  }
});

test('recordAbstention rethrows non-postgres errors', async () => {
  const db = fakeDb();
  const genericError = new Error('Network timeout');
  db.setFromReturn(null, genericError);
  const agent = { id: 'agent-1' };
  try {
    await recordAbstention({
      db,
      waveRunId: 'wave-run-123',
      agent,
      reason: 'abstain',
      actionKey: 'key-1',
      dbTimeoutMs: 10000,
    });
    assert.fail('should have thrown');
  } catch (e) {
    assert.match(e.message, /Network timeout/);
  }
});
