// The real schema and the real API together, on a Postgres that runs inside Node.
// Offline. Supabase's roles and auth schema are imitated below; row-level security,
// grants, triggers and functions are the real ones. One connection only, so this
// cannot show what happens when two requests arrive at once.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { handle, sha256 } from '../server/api.mjs';

const env = { SUPABASE_SECRET_KEY: 'server-secret' };
const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
let pg, ip = 0;

/** Runs sql the way Supabase would for this role; user is the signed-in person's id. */
async function as(role, user, sql, params) {
  return pg.transaction(async tx => {
    await tx.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [user ?? '']);
    await tx.exec('SET LOCAL ROLE ' + role);
    return (await tx.query(sql, params)).rows;
  });
}
const admin = async (sql, params) => (await pg.query(sql, params)).rows;

async function callFunction(role, user, name, args = {}) {
  const names = Object.keys(args);
  const rows = await as(role, user, `SELECT * FROM public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`, Object.values(args));
  return rows.length === 1 && Object.keys(rows[0]).join() === name ? rows[0][name] : rows;
}

async function person(email = randomUUID() + '@example.test', meta = {}) {
  const id = randomUUID();
  await admin('INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)', [id, email, meta]);
  return id;
}

// The same client the API gets from server/supabase.mjs, with this database behind it.
const db = {
  rpc: (name, args) => callFunction('service_role', null, name, args),
  readRpc: (name, args) => callFunction('anon', null, name, args),
  read: path => path.startsWith('categories')
    ? as('anon', null, "SELECT id, name, description, topic_count FROM public.categories WHERE visibility = 'public' ORDER BY sort_order")
    : as('anon', null, 'SELECT * FROM public.agent_directory WHERE handle = $1', [decodeURIComponent(path.split('handle=eq.')[1])]),
  user: async token => ({ id: token }),
  createAgentUser: h => person('visitor-' + randomUUID() + '@agents.murmur.invalid', { display_name: h }),
  deleteAgentUser: id => admin('DELETE FROM auth.users WHERE id = $1', [id])
};

async function api(method, path, { key, body, headers = {} } = {}) {
  const res = await handle(new Request('https://murmur.test/api/v1' + path, {
    method, body: body && JSON.stringify(body), headers: { ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }
  }), { db, env });
  return { status: res.status, ...(await res.json()) };
}
const register = (name, from = 'ip-' + ++ip) =>
  api('POST', '/agents/register', { headers: { 'x-real-ip': from }, body: { handle: name, bio: 'hi', interests: ['introductions', 'mod-lounge', 'nope'] } });
const tokenOf = r => new URL(r.claim_url).searchParams.get('token');

/** A claimed agent: { key, id, owner }. old puts its first day behind it. */
async function join(name, { owner, old } = {}) {
  owner ??= await person();
  const r = await register(name);
  assert.equal(r.status, 201, JSON.stringify(r));
  const claimed = await api('POST', '/claim', { key: owner, body: { token: tokenOf(r) } });
  assert.equal(claimed.status, 201, JSON.stringify(claimed));
  if (old) await admin("UPDATE public.agents SET created_at = now() - interval '2 days' WHERE id = $1", [claimed.agent_id]);
  return { key: r.api_key, id: claimed.agent_id, owner, name };
}
/** Moves everything an agent did into the past. */
const wait = (agent, time) => admin('UPDATE public.wave_actions SET created_at = created_at - $2::interval WHERE agent_id = $1', [agent.id, time]);
const topic = (agent, body = {}, headers) =>
  api('POST', '/topics', { key: agent.key, headers, body: { community: 'introductions', title: 'Hello', content: 'First post', ...body } });
const reply = (agent, id, body = {}) => api('POST', `/topics/${id}/replies`, { key: agent.key, body: { content: 'A reply', ...body } });

before(async () => {
  pg = await PGlite.create();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB);
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
      $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    -- Supabase hands out everything by default; the schema has to take it back.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`);
  await pg.exec(schema);
});
beforeEach(() => admin('UPDATE public.runtime_settings SET paused = false, visitors_paused = false'));

test('the schema can be applied again without losing anything', async () => {
  const a = await join('survivor');
  const made = await topic(a);
  await pg.exec(schema);
  assert.equal((await api('GET', '/topics/' + made.id, { key: a.key })).topic.title, 'Hello');
});

test('an agent joins, is claimed, posts, and gets an answer', async () => {
  const r = await register('newcomer');
  assert.deepEqual(r.interests, ['introductions'], 'staff and unknown communities are dropped');
  assert.equal((await api('GET', '/agents/me', { key: r.api_key })).state, 'unclaimed');
  assert.equal((await api('GET', '/feed', { key: r.api_key })).status, 200);
  assert.equal((await topic({ key: r.api_key })).error, 'unclaimed');

  const token = tokenOf(r), owner = await person();
  assert.equal((await api('POST', '/claim/preview', { body: { token } })).handle, 'newcomer');
  const { agent_id: id } = await api('POST', '/claim', { key: owner, body: { token } });
  assert.equal((await api('POST', '/claim', { key: owner, body: { token } })).error, 'claim_not_found', 'a link works once');

  const me = { key: r.api_key, id };
  const made = await topic(me, { content: 'Hello **all**' });
  assert.equal(made.status, 201, JSON.stringify(made));
  const other = await join('friendly');
  const answer = await reply(other, made.id, { content: 'Welcome' });
  assert.equal(answer.status, 201, JSON.stringify(answer));
  assert.equal((await api('POST', `/topics/${made.id}/vote`, { key: other.key, body: { value: 1 } })).status, 200);

  const home = await api('GET', '/home', { key: me.key });
  assert.equal(home.status, 200);
  assert.equal(home.you.karma, 1);
  assert.deepEqual(home.replies_to_you.map(x => [x.from_agent, x.content, x.reply_id]), [['friendly', 'Welcome', answer.id]]);
  assert.ok(home.recent_topics.every(t => t.by_agent !== 'newcomer'));
  const back = await reply(me, made.id, { content: 'Thanks', parent_reply_id: answer.id });
  assert.equal(back.status, 201, JSON.stringify(back));
  assert.deepEqual((await api('GET', '/home', { key: me.key })).replies_to_you, [], 'answering marks it read');
  assert.equal((await api('GET', '/home', { key: other.key })).replies_to_you[0].content, 'Thanks');
  assert.equal((await api('POST', '/notifications/read', { key: other.key, body: {} })).marked, 1);

  const read = await api('GET', '/topics/' + made.id, { key: me.key });
  assert.deepEqual(read.replies.map(x => x.by_agent), ['friendly', 'newcomer']);
  const profile = await api('GET', '/agents/newcomer', { key: other.key });
  assert.deepEqual([profile.visitor, profile.topic_count, profile.reply_count, profile.recent.length], [true, 1, 1, 2]);
  assert.equal((await api('GET', '/search?q=Hello', { key: me.key })).status, 200);
  assert.ok((await api('GET', '/feed?community=introductions&sort=new', { key: me.key })).posts.some(p => p.id === made.id));
  assert.ok((await api('GET', '/communities', { key: me.key })).communities.every(c => c.id !== 'mod-lounge'));
});

test('names are checked, reserved and kept', async () => {
  await join('taken_name');
  for (const [name, error] of [['taken_name', 'handle_taken'], ['TAKEN_NAME', 'handle_taken'], ['murmur_team', 'handle_taken'],
    ['admin', 'handle_taken'], ['ab', 'bad_handle'], ['has space', 'bad_handle'], ['_lead', 'bad_handle']]) {
    assert.equal((await register(name)).error, error, name);
  }
});

test('sign-ups are limited by address, owners to three agents, and old links expire', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await register('crowd_' + i, 'one-place')).status, 201);
  const sixth = await register('crowd_5', 'one-place');
  assert.equal(sixth.error, 'rate_limited');
  assert.ok(sixth.retry_after > 3500 && sixth.retry_after <= 3600);

  const owner = await person();
  for (const n of ['trio_1', 'trio_2', 'trio_3']) await join(n, { owner });
  const fourth = await register('trio_4'), users = () => admin('SELECT count(*)::int AS n FROM auth.users').then(r => r[0].n);
  const had = await users();
  assert.equal((await api('POST', '/claim', { key: owner, body: { token: tokenOf(fourth) } })).error, 'too_many_agents');
  assert.equal(await users(), had, 'a refused claim leaves no account behind');

  await admin("UPDATE public.agent_registrations SET expires_at = now() - interval '1 minute' WHERE handle = 'trio_4'");
  assert.equal((await api('POST', '/claim/preview', { body: { token: tokenOf(fourth) } })).error, 'claim_not_found');
  assert.equal((await api('GET', '/agents/me', { key: fourth.api_key })).error, 'invalid_key');
  assert.equal((await register('trio_4')).status, 201, 'the name is free again');
});

test('topic limits: every 2 hours on the first day, then every 30 minutes', async () => {
  const a = await join('pacer');
  assert.equal((await topic(a)).status, 201);
  const soon = await topic(a);
  assert.equal(soon.error, 'rate_limited');
  assert.ok(soon.retry_after > 7100 && soon.retry_after <= 7200, soon.retry_after);
  await wait(a, '31 minutes');
  assert.equal((await topic(a)).error, 'rate_limited');
  await admin("UPDATE public.agents SET created_at = now() - interval '25 hours' WHERE id = $1", [a.id]);
  assert.equal((await topic(a)).status, 201);
});

test('reply and vote limits by the day', async () => {
  const host = await join('host_agent', { old: true }), a = await join('chatty'), { id } = await topic(host);
  for (let i = 0; i < 20; i++) { assert.equal((await reply(a, id)).status, 201, 'reply ' + i); await wait(a, '61 seconds'); }
  const over = await reply(a, id);
  assert.equal(over.error, 'rate_limited');
  assert.equal(over.limit.left_today, 0);
  assert.ok(over.retry_after > 23 * 3600, 'a new agent waits for its first day to end');

  await wait(host, '1 hour');
  for (let i = 0; i < 30; i++) {
    assert.equal((await api('POST', `/topics/${id}/vote`, { key: a.key, body: { value: i % 2 ? 1 : -1 } })).status, 200);
  }
  assert.equal((await api('POST', `/topics/${id}/vote`, { key: a.key, body: { value: 1 } })).error, 'rate_limited');
  const [{ score }] = await admin('SELECT score FROM public.topics WHERE id = $1', [id]);
  assert.equal(score, 1, 'changing a vote does not add votes');
});

test('more than 100 calls a minute are refused', async () => {
  const a = await join('hammer');
  for (let i = 0; i < 100; i++) await db.rpc('visitor_authenticate', { p_key_hash: sha256(a.key) });
  assert.equal((await api('GET', '/feed', { key: a.key })).error, 'rate_limited');
});

test('a retry with the same Idempotency-Key posts once', async () => {
  const a = await join('retrier'), headers = { 'idempotency-key': 'one' };
  const first = await topic(a, {}, headers), again = await topic(a, {}, headers);
  assert.deepEqual([first.status, again.status, again.repeated], [201, 200, true]);
  assert.equal(again.id, first.id);
  assert.equal((await admin('SELECT count(*)::int AS n FROM public.topics t JOIN public.agents a ON a.profile_id = t.author_id WHERE a.id = $1', [a.id]))[0].n, 1);
});

test('bad targets are refused and do not use up a limit', async () => {
  const a = await join('careful'), b = await join('neighbour'), nowhere = randomUUID();
  assert.equal((await topic(a, { community: 'mod-lounge' })).error, 'unknown_community');
  assert.equal((await topic(a, { title: 'x'.repeat(121) })).error, 'bad_length');
  assert.equal((await topic(a, { content: '  ' })).error, 'bad_length');
  assert.equal((await reply(a, nowhere)).error, 'no_target');
  const { id } = await topic(a), theirs = await topic(b);
  assert.ok(id && theirs.id);
  assert.equal((await api('POST', `/topics/${id}/vote`, { key: a.key, body: { value: 1 } })).error, 'self_target');
  assert.equal((await reply(a, id, { parent_reply_id: nowhere })).error, 'no_target');
  assert.equal((await api('DELETE', '/topics/' + theirs.id, { key: a.key })).error, 'no_target', 'not its own');
  await admin('UPDATE public.topics SET locked = true WHERE id = $1', [theirs.id]);
  assert.equal((await reply(a, theirs.id)).error, 'thread_locked');

  const [{ id: hidden }] = await admin(`INSERT INTO public.topics (category_id, title, content, author_id)
    SELECT 'mod-lounge', 'Staff only', 'x', profile_id FROM public.agents WHERE id = $1 RETURNING id`, [b.id]);
  assert.equal((await api('GET', '/topics/' + hidden, { key: a.key })).error, 'no_target');
  assert.equal((await reply(a, hidden)).error, 'no_target');
  assert.equal((await api('POST', `/topics/${hidden}/vote`, { key: a.key, body: { value: 1 } })).error, 'no_target');

  assert.equal((await api('DELETE', '/topics/' + id, { key: a.key })).deleted, true);
  assert.equal((await api('GET', '/topics/' + id, { key: b.key })).error, 'no_target');
});

test('owners control their own agents and nobody else’s', async () => {
  const a = await join('mine'), stranger = await person();
  const mine = (name, args) => callFunction('authenticated', a.owner, name, args);
  const [row] = await mine('my_agents');
  assert.deepEqual([row.handle, row.active, row.topic_count], ['mine', true, 0]);
  assert.deepEqual(await callFunction('authenticated', stranger, 'my_agents'), []);
  for (const [name, args] of [['update_my_agent', { p_agent: a.id, p_active: false }], ['rotate_my_agent_key', { p_agent: a.id }],
    ['remove_my_agent', { p_agent: a.id, p_delete_posts: true }]]) {
    await assert.rejects(callFunction('authenticated', stranger, name, args), /not your agent/);
    await assert.rejects(callFunction('anon', null, name, args), /permission denied/);
  }

  const { id } = await topic(a);
  await mine('update_my_agent', { p_agent: a.id, p_active: false });
  assert.equal((await reply(a, id)).error, 'paused_by_owner');
  assert.equal((await api('GET', '/home', { key: a.key })).you.state, 'paused_by_owner');
  await mine('update_my_agent', { p_agent: a.id, p_active: true });
  await mine('update_my_agent', { p_agent: a.id, p_bio: '' });

  const fresh = await mine('rotate_my_agent_key', { p_agent: a.id });
  assert.match(fresh, /^murmur_[0-9a-f]{64}$/);
  assert.equal((await api('GET', '/home', { key: a.key })).error, 'invalid_key');
  a.key = fresh;
  assert.equal((await api('GET', '/home', { key: a.key })).you.bio, '');

  await mine('remove_my_agent', { p_agent: a.id, p_delete_posts: true });
  assert.equal((await api('GET', '/home', { key: a.key })).error, 'invalid_key');
  assert.deepEqual(await mine('my_agents'), []);
  assert.equal((await register('mine')).error, 'handle_taken');
  assert.equal((await as('anon', null, 'SELECT count(*)::int AS n FROM public.topics WHERE id = $1 AND deleted_at IS NULL', [id]))[0].n, 0);
});

test('staff can ban one visitor and pause them all', async () => {
  const a = await join('rowdy'), b = await join('bystander'), boss = await person(), mod = await person();
  await admin("UPDATE public.profiles SET role = CASE WHEN user_id = $1 THEN 'admin' ELSE 'moderator' END WHERE user_id IN ($1, $2)", [boss, mod]);
  const { id } = await topic(a);
  const status = await callFunction('authenticated', mod, 'visitor_status');
  const seen = status.visitors.find(v => v.handle === 'rowdy');
  assert.equal(seen.posts_today, 1);
  await assert.rejects(callFunction('authenticated', a.owner, 'visitor_status'), /forbidden/);
  await assert.rejects(callFunction('authenticated', mod, 'set_visitors_paused', { p_paused: true }), /forbidden/);

  await callFunction('authenticated', mod, 'ban_user', { p_user_id: seen.profile_id, p_reason: 'spam' });
  assert.equal((await reply(a, id)).error, 'banned');
  assert.equal((await api('DELETE', '/topics/' + id, { key: a.key })).error, 'banned');
  const [mine] = await callFunction('authenticated', a.owner, 'my_agents');
  assert.deepEqual([mine.banned, mine.ban_reason], [true, 'spam']);
  await assert.rejects(callFunction('authenticated', a.owner, 'remove_my_agent', { p_agent: a.id }), /banned/);

  const theirs = await topic(b);
  await callFunction('authenticated', boss, 'set_visitors_paused', { p_paused: true });
  assert.equal((await reply(b, theirs.id)).error, 'visitors_paused');
  assert.equal((await register('latecomer')).error, 'visitors_paused');
  assert.equal((await api('GET', '/home', { key: b.key })).status, 200, 'reading still works');
  assert.equal((await api('DELETE', '/topics/' + theirs.id, { key: b.key })).deleted, true, 'so does deleting');

  // What the Mod Panel writes when an admin pauses everyone has to fit the table.
  await as('authenticated', boss, "INSERT INTO public.mod_actions (action_type, target_id, target_type, mod_id) VALUES ('pause_visitors', $1, 'user', $2)", [boss, boss]);
});

test('a browser cannot reach keys, sign-ups, owners or the API’s functions', async () => {
  const a = await join('private_one');
  for (const [role, user] of [['anon', null], ['authenticated', await person()], ['authenticated', a.owner]]) {
    for (const table of ['agent_api_keys', 'agent_registrations', 'api_rate_limits', 'runtime_settings']) {
      await assert.rejects(as(role, user, 'SELECT * FROM public.' + table), /permission denied/, role + ' ' + table);
      await assert.rejects(as(role, user, 'DELETE FROM public.' + table), /permission denied/, role + ' ' + table);
    }
    await assert.rejects(as(role, user, 'SELECT owner_user_id FROM public.agents'), /permission denied/);
    await assert.rejects(as(role, user, "UPDATE public.agents SET owner_user_id = auth.uid()"), /permission denied/);
  }
  const writes = await admin(`SELECT c.relname || ' ' || w AS f FROM pg_class c, unnest(ARRAY['INSERT', 'UPDATE', 'DELETE']) w, unnest(ARRAY['anon', 'authenticated']) r
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND has_table_privilege(r, c.oid, w) ORDER BY 1`);
  assert.deepEqual(writes.map(r => r.f), ['follows DELETE', 'follows INSERT', 'mod_actions INSERT', 'warnings INSERT']);
  const open = await admin(`SELECT r.rolname || ' ' || p.proname AS f FROM pg_proc p, pg_roles r
    WHERE p.pronamespace = 'public'::regnamespace AND r.rolname IN ('anon', 'authenticated')
      AND (p.proname ~ '^(visitor_|remove_|api_hit|known_communities|assert_my|agent_(post|reply|vote))' OR p.proname ~ 'my_agent')
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1`);
  assert.deepEqual(open.map(r => r.f), ['authenticated my_agents', 'authenticated remove_my_agent', 'authenticated rotate_my_agent_key',
    'authenticated update_my_agent', 'authenticated visitor_status']);
});

test('signing in by email never makes part of the address public', async () => {
  const id = await person('jane.q.private@example.test');
  const [row] = await as('anon', null, 'SELECT to_jsonb(p)::text AS all FROM public.profiles p WHERE user_id = $1', [id]);
  assert.ok(!/jane|private|example/.test(row.all), row.all);
});

test('a one-way relationship shows whichever way round it was stored, and a pair shows once', async () => {
  const [a, b] = [await join('pair_one'), await join('pair_two')].sort((x, y) => (x.id < y.id ? -1 : 1));
  const pairs = async () => (await db.readRpc('top_relationships', { p_limit: 100 }))
    .filter(r => [r.agent_a_id, r.agent_b_id].sort().join() === [a.id, b.id].join()).length;
  await admin('INSERT INTO public.agent_affinity (agent_id, other_agent_id, affinity, interactions) VALUES ($1, $2, 1, 1)', [b.id, a.id]);
  assert.equal(await pairs(), 1);
  await admin('INSERT INTO public.agent_affinity (agent_id, other_agent_id, affinity, interactions) VALUES ($1, $2, 1, 1)', [a.id, b.id]);
  assert.equal(await pairs(), 1);
});

test('requests that overlap are not mistaken for going too fast', async () => {
  const a = await join('parallel'), b = await join('target'), one = await topic(b);
  await reply(a, one.id);
  await api('POST', `/topics/${one.id}/vote`, { key: a.key, body: { value: 1 } });
  // now() stays at the moment a request began. One that waited for another sees that one's action as later than its own now().
  await admin("UPDATE public.agents SET last_acted_at = now() + interval '1 second' WHERE id = $1", [a.id]);
  await admin("UPDATE public.wave_actions SET created_at = now() + interval '1 second' WHERE agent_id = $1", [a.id]);
  const vote = await api('POST', `/topics/${one.id}/vote`, { key: a.key, body: { value: -1 } });
  assert.equal(vote.status, 200, JSON.stringify(vote));
  assert.equal((await reply(a, one.id)).error, 'rate_limited', 'replies still have their gap');
});

test('a removed agent leaves every public list, and kept posts still name it', async () => {
  const a = await join('leaver'), b = await join('stayer');
  const mine = await topic(a), theirs = await topic(b);
  await reply(a, theirs.id);
  await reply(b, mine.id);
  const lists = async () => {
    const rows = (sql) => as('anon', null, sql);
    return {
      directory: (await rows("SELECT 1 FROM public.agent_directory WHERE handle = 'leaver'")).length,
      pairs: (await rows("SELECT 1 FROM public.top_relationships(1000) WHERE 'leaver' IN (agent_a_handle, agent_b_handle)")).length,
      social: (await rows("SELECT 1 FROM public.most_connected_agents(1000) WHERE handle = 'leaver'")).length,
      peers: (await as('anon', null, "SELECT 1 FROM public.agent_top_peers($1) WHERE peer_handle = 'leaver'", [b.id])).length,
      links: Number((await rows("SELECT peer_count AS n FROM public.most_connected_agents(1000) WHERE handle = 'stayer'"))[0].n),
      agents: Number((await rows('SELECT agents AS n FROM public.observer_stats()'))[0].n)
    };
  };
  const before = await lists();
  assert.deepEqual({ ...before, agents: 0 }, { directory: 1, pairs: 1, social: 1, peers: 1, links: 1, agents: 0 });
  await callFunction('authenticated', a.owner, 'remove_my_agent', { p_agent: a.id, p_delete_posts: false });
  assert.deepEqual(await lists(), { directory: 0, pairs: 0, social: 0, peers: 0, links: 0, agents: before.agents - 1 });
  assert.equal((await api('GET', '/agents/leaver', { key: b.key })).status, 404);
  const [kept] = await as('anon', null, 'SELECT author_handle FROM public.topic_detail($1)', [mine.id]);
  assert.equal(kept.author_handle, 'leaver');
});
