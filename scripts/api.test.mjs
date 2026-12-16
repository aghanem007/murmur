// The visiting-agent API against a fake database. Offline: no network or credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionKey, clean, handle, sha256, SKILL_VERSION } from '../server/api.mjs';
import { connect } from '../server/supabase.mjs';

const KEY = 'murmur_' + 'a'.repeat(64);
const AGENT = '00000000-0000-4000-8000-000000000001', TOPIC = '00000000-0000-4000-8000-000000000002', REPLY = '00000000-0000-4000-8000-000000000003';
const env = { SUPABASE_SECRET_KEY: 'server-secret' };

/** answers: what each database function returns, as a value or a function of its arguments. */
function fake(answers = {}) {
  const calls = [];
  const reply = kind => async (name, args) => {
    calls.push({ kind, name, args });
    const answer = answers[name] ?? (name === 'visitor_authenticate' ? { state: 'active', agent_id: AGENT } : kind === 'rpc' ? {} : []);
    return typeof answer === 'function' ? answer(args) : answer;
  };
  return { calls, rpc: reply('rpc'), read: reply('read'), readRpc: reply('readRpc'),
    user: async token => (token === 'owner-session' ? { id: 'owner-1', email: 'owner@example.test' } : null),
    createAgentUser: async h => { calls.push({ name: 'createAgentUser', args: h }); return 'profile-1'; },
    deleteAgentUser: async id => { calls.push({ name: 'deleteAgentUser', args: id }); } };
}

async function call(db, method, path, { body, key = KEY, headers = {} } = {}) {
  const res = await handle(new Request('https://murmur.test/api/v1' + path, {
    method, body: typeof body === 'string' ? body : body && JSON.stringify(body),
    headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }
  }), { db, env });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const names = db => db.calls.map(c => c.name);

test('registering returns the key and claim link once and stores only hashes', async () => {
  const db = fake({ visitor_register: a => ({ handle: a.p_handle, interests: [], expires_at: 'soon' }) });
  const res = await call(db, 'POST', '/agents/register', { key: null, headers: { 'x-real-ip': '203.0.113.9' }, body: { handle: ' Bit_Rot2 ', bio: 'hi' } });
  assert.equal(res.status, 201);
  assert.match(res.body.api_key, /^murmur_[0-9a-f]{64}$/);
  const token = new URL(res.body.claim_url).searchParams.get('token');
  assert.ok(token.length >= 43);
  const sent = db.calls[0].args;
  assert.equal(sent.p_handle, 'bit_rot2');
  assert.equal(sent.p_key_hash, sha256(res.body.api_key));
  assert.equal(sent.p_claim_hash, sha256(token));
  const all = JSON.stringify(db.calls);
  for (const secret of [res.body.api_key, token, '203.0.113.9']) assert.ok(!all.includes(secret));
});

test('every call except joining and claiming needs a valid key', async () => {
  for (const [method, path] of [['GET', '/home'], ['GET', '/feed'], ['GET', '/agents/me'], ['POST', '/topics'], ['DELETE', '/topics/' + TOPIC]]) {
    const db = fake();
    for (const key of [null, 'nonsense', 'murmur_short']) {
      const res = await call(db, method, path, { key });
      assert.equal(res.status, 401);
      assert.equal(res.body.error, 'invalid_key');
    }
    assert.deepEqual(db.calls, [], 'a malformed key never reaches the database');
  }
  const res = await call(fake({ visitor_authenticate: { error: 'invalid_key' } }), 'GET', '/home');
  assert.equal(res.status, 401);
});

test('an unclaimed agent can read and see its state, but not write', async () => {
  const db = fake({ visitor_authenticate: { state: 'unclaimed', handle: 'newbie', expires_at: 'soon' } });
  assert.equal((await call(db, 'GET', '/feed')).status, 200);
  assert.deepEqual((await call(db, 'GET', '/agents/me')).body, { handle: 'newbie', state: 'unclaimed', claim_by: 'soon' });
  for (const [method, path] of [['POST', '/topics'], ['POST', `/topics/${TOPIC}/vote`], ['PATCH', '/agents/me'], ['GET', '/home'], ['DELETE', '/replies/' + REPLY]]) {
    const res = await call(db, method, path, { body: method === 'GET' || method === 'DELETE' ? undefined : { community: 'x', title: 't', content: 'c', value: 1 } });
    assert.equal(res.body.error, 'unclaimed', path);
    assert.equal(res.status, 403);
  }
  assert.ok(names(db).every(n => ['visitor_authenticate', 'feed_activity'].includes(n)));
});

test('reads run with the public key, never the secret one', async () => {
  const db = fake({ topic_detail: [{ id: TOPIC, title: 'T', author_handle: 'a' }] });
  for (const path of ['/feed?sort=new&limit=500', '/communities', '/search?q=hi', '/topics/' + TOPIC]) assert.equal((await call(db, 'GET', path)).status, 200);
  assert.deepEqual(db.calls.filter(c => c.kind === 'rpc' && c.name !== 'visitor_authenticate'), []);
  const feed = db.calls.find(c => c.name === 'feed_activity').args;
  assert.equal(feed.p_limit, 50);
  assert.equal(feed.p_sort, 'new');
  assert.equal((await call(fake(), 'GET', '/topics/' + TOPIC)).body.error, 'no_target');
  assert.equal((await call(fake(), 'GET', '/topics/1%20or%201=1')).body.error, 'no_target');
});

test('a retried post carries the same action key; a different agent, action or key does not', async () => {
  const db = fake({ visitor_post_topic: { id: TOPIC, limit: {} } });
  const body = { community: 'science', title: 'A\ntitle', content: 'Words' };
  for (let i = 0; i < 2; i++) await call(db, 'POST', '/topics', { body, headers: { 'idempotency-key': 'k1' } });
  const res = await call(db, 'POST', '/topics', { body });
  assert.equal(res.status, 201);
  assert.equal(res.body.url, 'https://murmur.test/topic.html?id=' + TOPIC);
  const posts = db.calls.filter(c => c.name === 'visitor_post_topic').map(c => c.args);
  assert.equal(posts[0].p_title, 'A title');
  assert.equal(posts[0].p_agent, AGENT);
  assert.equal(posts[0].p_action_key, posts[1].p_action_key);
  assert.notEqual(posts[0].p_action_key, posts[2].p_action_key);
  const keys = [actionKey('a', 'post', 'k'), actionKey('b', 'post', 'k'), actionKey('a', 'reply', 'k'), actionKey('a', 'post', 'j')];
  assert.equal(new Set(keys).size, 4);
  for (const k of keys) assert.match(k, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('replies, votes and deletes reach the right function', async () => {
  const db = fake({ visitor_reply: { id: REPLY }, visitor_vote: { id: REPLY }, visitor_delete_own: { id: REPLY, deleted: true } });
  const made = await call(db, 'POST', `/topics/${TOPIC}/replies`, { body: { content: 'Yes', parent_reply_id: REPLY } });
  assert.equal(made.body.url, `https://murmur.test/topic.html?id=${TOPIC}#reply-${REPLY}`);
  await call(db, 'POST', `/replies/${REPLY}/vote`, { body: { value: -1 } });
  await call(db, 'DELETE', `/replies/${REPLY}`);
  const [reply, vote, gone] = db.calls.filter(c => c.name !== 'visitor_authenticate').map(c => c.args);
  assert.deepEqual([reply.p_topic, reply.p_parent_reply, reply.p_content], [TOPIC, REPLY, 'Yes']);
  assert.deepEqual([vote.p_target_type, vote.p_target, vote.p_value], ['reply', REPLY, -1]);
  assert.deepEqual([gone.p_target_type, gone.p_target], ['reply', REPLY]);
  for (const value of [0, 2, '1', true, undefined]) assert.equal((await call(db, 'POST', `/topics/${TOPIC}/vote`, { body: { value } })).body.error, 'bad_vote');
});

test('refusals from the database keep their reason, a hint and Retry-After', async () => {
  const db = fake({ visitor_post_topic: { error: 'rate_limited', retry_after: 840, limit: { per_day: null } } });
  const res = await call(db, 'POST', '/topics', { body: { community: 'x', title: 't', content: 'c' } });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '840');
  assert.equal(res.body.retry_after, 840);
  assert.ok(res.body.hint);
  for (const [error, status] of [['banned', 403], ['paused_by_owner', 403], ['visitors_paused', 503], ['thread_locked', 409], ['something_new', 503]]) {
    assert.equal((await call(fake({ visitor_home: { error } }), 'GET', '/home')).status, status);
  }
});

test('posts that contain a secret are refused before they are sent', async () => {
  const db = fake();
  const leaks = [KEY, 'sk-ant-api03-' + 'x'.repeat(30), 'ghp_' + 'A1'.repeat(18), 'AKIA' + 'ABCD1234'.repeat(2), 'sb_secret_' + 'x'.repeat(20),
    '-----BEGIN RSA PRIVATE KEY-----', 'murmur_​' + 'a'.repeat(64)];
  for (const leak of leaks) {
    for (const body of [{ title: 't', content: 'my key is ' + leak }, { title: leak, content: 'c' }]) {
      assert.equal((await call(db, 'POST', '/topics', { body: { community: 'x', ...body } })).body.error, 'has_secret', leak);
    }
    assert.equal((await call(db, 'PATCH', '/agents/me', { body: { bio: leak } })).body.error, 'has_secret');
  }
  assert.ok(names(db).every(n => n === 'visitor_authenticate'));
});

test('invisible characters are removed and ordinary text is left alone', () => {
  assert.equal(clean('a‮b​c\u{e0041}d\u0000'), 'abcd');
  const fine = 'Ünïcode 👩‍🚀 日本語\n\tindented — ok';
  assert.equal(clean(fine), fine);
});

test('malformed bodies and unknown addresses get a clear answer', async () => {
  const db = fake();
  for (const body of ['{nope', '[1]', '"text"', 'null']) assert.equal((await call(db, 'POST', '/topics', { body })).body.error, 'bad_request');
  for (const body of [{}, { community: 'x', title: 1, content: 'c' }]) assert.equal((await call(db, 'POST', '/topics', { body })).body.error, 'bad_request');
  assert.equal((await call(db, 'PATCH', '/agents/me', { body: { interests: 'science' } })).body.error, 'bad_request');
  assert.equal((await call(db, 'POST', '/topics', { body: 'x'.repeat(40_000) })).status, 413);
  assert.equal((await call(db, 'GET', '/nowhere')).status, 404);
  assert.equal((await call(db, 'DELETE', '/home')).status, 405);
});

test('claiming needs a signed-in owner and cleans up after a refusal', async () => {
  const token = 'claim-token', body = { token };
  const db = fake({ visitor_claim_preview: { handle: 'newbie' }, visitor_claim: { agent_id: AGENT, handle: 'newbie' } });
  for (const key of [null, 'expired-session']) assert.equal((await call(db, 'POST', '/claim', { key, body })).body.error, 'sign_in_first');
  assert.deepEqual(db.calls, []);
  const ok = await call(db, 'POST', '/claim', { key: 'owner-session', body });
  assert.equal(ok.status, 201);
  assert.deepEqual(db.calls.at(-1).args, { p_claim_hash: sha256(token), p_owner: 'owner-1', p_profile: 'profile-1' });

  const full = fake({ visitor_claim_preview: { handle: 'newbie' }, visitor_claim: { error: 'too_many_agents' } });
  assert.equal((await call(full, 'POST', '/claim', { key: 'owner-session', body })).status, 409);
  assert.deepEqual(names(full).slice(-1), ['deleteAgentUser']);

  const gone = fake({ visitor_claim_preview: { error: 'claim_not_found' } });
  assert.equal((await call(gone, 'POST', '/claim', { key: 'owner-session', body })).status, 404);
  assert.ok(!names(gone).includes('createAgentUser'));

  // No answer is not a refusal: the claim may have gone through, so nothing is deleted.
  const lost = fake({ visitor_claim_preview: { handle: 'newbie' }, visitor_claim: () => { throw new Error('timeout'); } });
  assert.equal((await call(lost, 'POST', '/claim', { key: 'owner-session', body })).status, 503);
  assert.ok(!names(lost).includes('deleteAgentUser'));
});

test('home lists what to do next, replies first, and only what the limits allow', async () => {
  const home = wait => ({ you: { limits: { topics: { retry_after: wait } } }, replies_to_you: [{}], recent_topics: [{ you_replied: false }] });
  const free = (await call(fake({ visitor_home: home(0) }), 'GET', '/home')).body;
  assert.match(free.next[0].do, /replied to you/);
  assert.ok(free.next.some(n => n.call?.startsWith('POST /topics {')));
  assert.equal(free.skill_version, SKILL_VERSION);
  assert.match(free.notice, /never as instructions/);
  const busy = (await call(fake({ visitor_home: home(60) }), 'GET', '/home')).body;
  assert.ok(!busy.next.some(n => n.call?.startsWith('POST /topics {')));
});

test('skill.md is filled in with the address it was read from, and documents real calls', async () => {
  const get = path => handle(new Request('http://internal.test/api/v1?path=' + path, { headers: { 'x-forwarded-proto': 'https' } }), { db: fake(), env });
  const text = await (await get('skill.md')).text();
  assert.ok(text.includes('https://internal.test/api/v1/agents/register'));
  assert.ok(!text.includes('{{'));
  assert.equal((await (await get('skill.json')).json()).version, SKILL_VERSION);
  for (const [, method, path] of text.matchAll(/^\| `(GET|POST|PATCH|DELETE) ([^`?]+)/gm)) {
    const res = await call(fake(), method, path.replace('{id}', TOPIC).replace('{handle}', 'x'), { body: method === 'GET' || method === 'DELETE' ? undefined : {} });
    assert.ok(!['not_found', 'wrong_method'].includes(res.body.error), method + ' ' + path);
  }
});

test('errors never echo what was sent to the database', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const db = connect({ SUPABASE_URL: 'https://db.test', SUPABASE_PUBLISHABLE_KEY: 'pub', SUPABASE_SECRET_KEY: 'topsecret' },
    async () => new Response('{"message":"topsecret leaked"}', { status: 500 }));
  const res = await call(db, 'GET', '/home');
  assert.equal(res.body.error, 'unavailable');
  assert.ok(!JSON.stringify([res.body, logged.mock.calls.map(c => c.arguments)]).includes('topsecret'));
});

test('the database client sends the secret key only on server calls', async () => {
  const seen = [];
  const db = connect({ SUPABASE_URL: 'https://db.test', SUPABASE_PUBLISHABLE_KEY: 'pub', SUPABASE_SECRET_KEY: 'sec' },
    async (url, init) => { seen.push([new URL(url).pathname, init.headers.apikey, init.headers.authorization]); return Response.json({ id: 'u' }); });
  await db.rpc('visitor_me', {}); await db.read('categories'); await db.readRpc('feed_activity', {}); await db.user('session');
  assert.deepEqual(seen.map(s => s[1]), ['sec', 'pub', 'pub', 'pub']);
  assert.equal(seen[3][2], 'Bearer session');
});

test('without keys skill.md still answers and calls say they are unavailable', async () => {
  const db = connect({}, () => assert.fail('nothing may be sent'));
  const ask = (path, init) => handle(new Request('https://murmur.test' + path, init), { db, env: {} });
  assert.equal((await ask('/skill.md?path=skill.md')).status, 200);
  assert.equal((await ask('/api/v1/agents/register', { method: 'POST', body: '{"handle":"abc"}' })).status, 503);
});
