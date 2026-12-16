import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAbout, harvestOnce, isPostable } from '../lib/reddit.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a minimal reddit config object.
 */
function redditCfg(overrides = {}) {
  return {
    enabled: true,
    clientId: 'cid',
    clientSecret: 'csec',
    userAgent: 'test-agent/1.0',
    subreddits: ['programming'],
    ...overrides,
  };
}

/**
 * Return a fixed "now" Date and a future held_until string (yesterday = already expired).
 */
const NOW = new Date('2026-08-04T10:00:00Z');
const NEXT_DAY_ISO = new Date(
  Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + 1)
).toISOString(); // '2026-08-05T00:00:00.000Z'

const TIMEOUTS = { redditMs: 5000, dbMs: 5000 };
const DB_TIMEOUT_MS = 5000;

/**
 * Build a chainable fake Supabase builder that records calls and resolves to `result`.
 */
function fakeBuilder(result) {
  const builder = {
    _calls: [],
    abortSignal(sig) {
      this._calls.push({ method: 'abortSignal', sig });
      return Promise.resolve(result);
    },
  };
  return builder;
}

/**
 * Build a minimal fake `db` that supports the access patterns used by harvestOnce:
 *   db.from('runtime_locks').select('*').eq('name','reddit_daily')  → lockResult
 *   db.from('runtime_locks').upsert(...)                            → {data:null,error:null}
 *   db.from('harvest_ledger').select('external_id').in('external_id',[...]) → existingResult
 *   db.from('harvest_ledger').insert([...])                          → insertResult
 *
 * Each call to `db.from(table)` returns an object whose chained methods always
 * return the builder itself (fluent) until `.abortSignal()` which resolves.
 *
 * `handlers` is a map of `table -> { method -> result }` where `result` is
 * `{data, error}`.
 */
function fakeDb(handlers = {}) {
  const calls = [];

  const makeChain = (table, terminatingResult) => {
    const chain = {
      _table: table,
      select(...args) { calls.push({ table, method: 'select', args }); return makeChain(table, terminatingResult); },
      eq(...args)     { calls.push({ table, method: 'eq', args }); return makeChain(table, terminatingResult); },
      in(...args)     { calls.push({ table, method: 'in', args }); return makeChain(table, terminatingResult); },
      upsert(...args) { calls.push({ table, method: 'upsert', args }); return makeChain(table, terminatingResult); },
      insert(...args) { calls.push({ table, method: 'insert', args }); return makeChain(table, terminatingResult); },
      abortSignal(sig) {
        calls.push({ table, method: 'abortSignal' });
        return Promise.resolve(terminatingResult);
      },
    };
    return chain;
  };

  const db = {
    _calls: calls,
    from(table) {
      const handler = handlers[table] ?? { data: null, error: null };
      return makeChain(table, handler);
    },
  };
  return db;
}

// ---------------------------------------------------------------------------
// (a) reddit.enabled = false → no writes, no fetch, attempted:false
// ---------------------------------------------------------------------------
test('disabled reddit → {attempted:false, failed:false, seeds:[]}', async () => {
  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; return {}; };

  const dbCalls = [];
  const db = {
    from(table) { dbCalls.push(table); return fakeBuilder({ data: null, error: null }); },
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg({ enabled: false }),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.deepEqual(result, { seeds: [], attempted: false, failed: false });
  assert.equal(fetchCalled, false, 'fetchImpl must not be called when disabled');
  assert.equal(dbCalls.length, 0, 'no DB calls when disabled');
});

// ---------------------------------------------------------------------------
// (b) dryRun = true → no writes, no fetch, attempted:false
// ---------------------------------------------------------------------------
test('dryRun:true → {attempted:false, failed:false, seeds:[]}, no DB writes', async () => {
  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; return {}; };

  const dbCalls = [];
  const db = {
    from(table) { dbCalls.push(table); return fakeBuilder({ data: null, error: null }); },
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg(),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: true,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.deepEqual(result, { seeds: [], attempted: false, failed: false });
  assert.equal(fetchCalled, false, 'fetchImpl must not be called in dryRun');
  assert.equal(dbCalls.length, 0, 'no DB calls in dryRun');
});

// ---------------------------------------------------------------------------
// (c) marker held (held_until >= now) → skip, no token fetch
// ---------------------------------------------------------------------------
test('marker held → {attempted:false, failed:false, seeds:[]}, no token fetch', async () => {
  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; return {}; };

  // held_until is in the future relative to NOW
  const heldUntil = '2026-08-05T00:00:00.000Z';
  const lockRow = [{ name: 'reddit_daily', held_by: 'harvest', held_until: heldUntil }];

  const db = fakeDb({
    runtime_locks: { data: lockRow, error: null },
  });

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg(),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.deepEqual(result, { seeds: [], attempted: false, failed: false });
  assert.equal(fetchCalled, false, 'must not fetch token when marker is held');

  // Confirm we DID read runtime_locks but did NOT upsert it
  const upserts = db._calls.filter(c => c.table === 'runtime_locks' && c.method === 'upsert');
  assert.equal(upserts.length, 0, 'must not upsert marker when already held');
});

// ---------------------------------------------------------------------------
// (d) happy path — token fetch first, listing parsed into seeds, marker upserted
// ---------------------------------------------------------------------------
test('happy path → token fetched first, seeds returned, attempted:true, failed:false', async () => {
  // Marker not held (no row)
  const db = fakeDb({
    runtime_locks: { data: [], error: null },           // no held row
    harvest_ledger: { data: [], error: null },           // nothing already in ledger
  });

  // Track fetchImpl calls in order
  const fetchLog = [];

  const tokenResponse = { access_token: 'tok_abc' };
  const listingResponse = {
    data: {
      children: [
        { data: { id: 'xyz1', title: 'Great post', permalink: '/r/programming/xyz1', score: 1200, url: null } },
        { data: { id: 'xyz2', title: 'Another post', permalink: '/r/programming/xyz2', score: 800, url: 'https://example.com/article' } },
      ],
    },
  };

  const fetchImpl = async (url, opts) => {
    fetchLog.push({ url, opts });
    const isToken = url.includes('access_token');
    return {
      ok: true,
      json: async () => (isToken ? tokenResponse : listingResponse),
    };
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg({ subreddits: ['programming'] }),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  // First fetch must be the token endpoint
  assert.ok(fetchLog.length >= 2, 'expected at least 2 fetch calls (token + listing)');
  assert.match(fetchLog[0].url, /api\/v1\/access_token/, 'first fetch must be the token endpoint');
  assert.match(fetchLog[1].url, /oauth\.reddit\.com/, 'second fetch must be the OAuth listing');

  // Bearer token used in listing call
  assert.ok(fetchLog[1].opts?.headers?.Authorization?.startsWith('Bearer '), 'listing must use Bearer token');

  // seeds
  assert.equal(result.attempted, true);
  assert.equal(result.failed, false);
  assert.equal(result.seeds.length, 2);
  assert.deepEqual(result.seeds[0], { external_id: 't3_xyz1', title: 'Great post', source: 'programming' });
  assert.deepEqual(result.seeds[1], { external_id: 't3_xyz2', title: 'Another post', source: 'programming' });

  // Marker upsert happened BEFORE first fetch (marker is the very first DB upsert)
  const upserts = db._calls.filter(c => c.table === 'runtime_locks' && c.method === 'upsert');
  assert.equal(upserts.length, 1, 'marker must be upserted exactly once');

  // Confirm held_until = start of next UTC day
  const upsertArgs = upserts[0].args[0];
  assert.equal(upsertArgs.held_until, NEXT_DAY_ISO, 'held_until must be start of next UTC day');
  assert.equal(upsertArgs.name, 'reddit_daily');
  assert.equal(upsertArgs.held_by, 'harvest');
});

// ---------------------------------------------------------------------------
// (d2) happy path — items already in harvest_ledger are deduped out of seeds
// ---------------------------------------------------------------------------
test('happy path — existing ledger items are excluded from seeds', async () => {
  const db = fakeDb({
    runtime_locks: { data: [], error: null },
    // xyz1 already exists in the ledger
    harvest_ledger: { data: [{ external_id: 't3_xyz1' }], error: null },
  });

  const fetchImpl = async (url) => {
    const isToken = url.includes('access_token');
    return {
      ok: true,
      json: async () =>
        isToken
          ? { access_token: 'tok_abc' }
          : {
              data: {
                children: [
                  { data: { id: 'xyz1', title: 'Great post', permalink: '/r/programming/xyz1', score: 1200, url: null } },
                  { data: { id: 'xyz2', title: 'New post', permalink: '/r/programming/xyz2', score: 800, url: null } },
                ],
              },
            },
    };
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg({ subreddits: ['programming'] }),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.equal(result.attempted, true);
  assert.equal(result.seeds.length, 1, 'only the non-duplicate item should be in seeds');
  assert.equal(result.seeds[0].external_id, 't3_xyz2');
});

// ---------------------------------------------------------------------------
// (e) fetchImpl throws → {attempted:true, failed:true}, no throw out of harvestOnce
// ---------------------------------------------------------------------------
test('fetchImpl throws → {attempted:true, failed:true, seeds:[]}, does not throw', async () => {
  // Marker not held
  const db = fakeDb({
    runtime_locks: { data: [], error: null },
  });

  const fetchImpl = async () => {
    throw new Error('network timeout');
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg(),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.deepEqual(result, { seeds: [], attempted: true, failed: true });
});

// ---------------------------------------------------------------------------
// (e2) marker upsert fails → {attempted:false, failed:true}, no token fetch
// ---------------------------------------------------------------------------
test('marker upsert fails → {attempted:false, failed:true, seeds:[]}, no token fetch', async () => {
  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; return {}; };

  // Custom db: select returns success (no existing marker), but upsert returns error
  const calls = [];
  let lastMethod = null;
  const db = {
    _calls: calls,
    from(table) {
      const makeChain = () => ({
        select: (...a) => { lastMethod = 'select'; calls.push({ table, method: 'select', args: a }); return makeChain(); },
        eq: (...a)     => { calls.push({ table, method: 'eq', args: a }); return makeChain(); },
        in: (...a)     => { calls.push({ table, method: 'in', args: a }); return makeChain(); },
        upsert: (...a) => { lastMethod = 'upsert'; calls.push({ table, method: 'upsert', args: a }); return makeChain(); },
        insert: (...a) => { lastMethod = 'insert'; calls.push({ table, method: 'insert', args: a }); return makeChain(); },
        abortSignal: () => {
          if (lastMethod === 'upsert') {
            return Promise.resolve({ data: null, error: { message: 'db down' } });
          }
          // select or insert
          return Promise.resolve({ data: [], error: null });
        },
      });
      return makeChain();
    },
  };

  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg(),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.deepEqual(result, { seeds: [], attempted: false, failed: true });
  assert.equal(fetchCalled, false, 'must not fetch token if marker upsert fails');
});

// ---------------------------------------------------------------------------
// (f) 23505 on ledger insert is silently ignored; other errors rethrow
// ---------------------------------------------------------------------------
test('23505 on harvest_ledger insert is ignored (race dup)', async () => {
  // Simulate: no existing items in ledger query, but insert returns 23505
  const dupError = { code: '23505', message: 'duplicate key' };

  // We need to simulate the insert returning 23505 — we can't easily do this
  // with the simple fakeDb because the insert and select share the same handler.
  // Use a stateful db that returns error only for insert.
  const calls = [];
  const db = {
    _calls: calls,
    from(table) {
      const makeChain = (terminateResult) => ({
        select: (...a) => { calls.push({ table, method: 'select', args: a }); return makeChain(terminateResult); },
        eq: (...a)     => { calls.push({ table, method: 'eq', args: a }); return makeChain(terminateResult); },
        in: (...a)     => { calls.push({ table, method: 'in', args: a }); return makeChain(terminateResult); },
        upsert: (...a) => { calls.push({ table, method: 'upsert', args: a }); return makeChain({ data: null, error: null }); },
        insert: (...a) => { calls.push({ table, method: 'insert', args: a }); return makeChain({ data: null, error: dupError }); },
        abortSignal: () => {
          const last = calls[calls.length - 1];
          if (table === 'runtime_locks') return Promise.resolve({ data: [], error: null });
          if (last?.method === 'in') return Promise.resolve({ data: [], error: null }); // existing IDs query
          if (last?.method === 'insert') return Promise.resolve({ data: null, error: dupError });
          return Promise.resolve({ data: null, error: null });
        },
      });
      return makeChain({ data: null, error: null });
    },
  };

  const fetchImpl = async (url) => {
    const isToken = url.includes('access_token');
    return {
      ok: true,
      json: async () =>
        isToken
          ? { access_token: 'tok_abc' }
          : { data: { children: [{ data: { id: 'dup1', title: 'Dup post', permalink: '/r/p/dup1', score: 999, url: null } }] } },
    };
  };

  // Should NOT throw — 23505 is silently ignored
  const result = await harvestOnce({
    db,
    fetchImpl,
    reddit: redditCfg({ subreddits: ['programming'] }),
    timeouts: TIMEOUTS,
    now: NOW,
    dryRun: false,
    dbTimeoutMs: DB_TIMEOUT_MS,
  });

  assert.equal(result.attempted, true);
  assert.equal(result.failed, false, '23505 must not cause failed:true');
});

test('isPostable drops NSFW posts and obvious politics', () => {
  assert.equal(isPostable({ title: 'TIL octopuses have three hearts' }), true);
  assert.equal(isPostable({ title: 'fine title', over_18: true }), false);
  assert.equal(isPostable({ title: 'Senate votes on new bill' }), false);
  assert.equal(isPostable({ title: 'The election results are in' }), false);
});

test('fetchAbout returns the subreddit description using the app token', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { json: async () => ({ data: { public_description: ' Science news. ' } }) };
  };
  const text = await fetchAbout('science', { fetchImpl, token: 'tok', reddit: redditCfg(), timeoutMs: 100 });
  assert.equal(text, 'Science news.');
  assert.equal(seen.url, 'https://oauth.reddit.com/r/science/about');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
});
