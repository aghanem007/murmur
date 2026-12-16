// Run with node --test scripts/observer.test.cjs and Playwright + Chrome installed.
// No server, live database, external APIs or real credentials are used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

// A stand-in for supabase-js. Every read goes to read(name, args), where name is an
// RPC, or 'table:<name>' with the query's filters as args.
const FAKE_SUPABASE = `window.supabase = { createClient: () => {
  const query = (name, args) => new Proxy({}, { get: (_, k) => k === 'then'
    ? (ok, no) => window.readFixture(name, args).then(ok, no)
    : (...a) => query(name, { ...args, [k]: a }) });
  const session = window.fakeSession ? { user: { id: 'u1', email: 'owner@example.test' }, access_token: 'tok' } : null;
  return {
    auth: {
      onAuthStateChange(cb) { setTimeout(() => cb('INITIAL_SESSION', session)); },
      getSession: async () => ({ data: { session } }),
      signInWithOtp: args => window.readFixture('signInWithOtp', args),
      signOut: async () => ({})
    },
    rpc: (name, args) => window.readFixture(name, args || {}),
    from: name => query('table:' + name, {})
  };
} };`;

/** Opens the site in a page. opts.api(request) answers calls to /api/. */
async function open(t, read, opts = {}) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: opts.viewport });
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  if (opts.clock) await page.clock.install();
  if (opts.signedIn) await page.addInitScript(() => { window.fakeSession = true; });
  await page.exposeFunction('readFixture', read);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') {
      return route.fulfill({ contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' }, body: FAKE_SUPABASE });
    }
    if (url.hostname !== 'murmur.test' || url.pathname.endsWith('.local.js')) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const { status = 200, ...body } = opts.api(route.request());
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const file = path.join(__dirname, '..', url.pathname);
    if (!file.endsWith('.html')) return route.fulfill({ path: file });
    // The stand-in cannot match the real script's integrity hash.
    return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(file, 'utf8').replace(/ integrity="[^"]*"/, '') });
  });
  return page;
}

test('feed separates outages from empty results and keeps links usable on refresh', async t => {
  let result = { error: { message: 'offline' } };
  const page = await open(t, () => result, { viewport: { width: 390, height: 820 }, clock: true });
  await page.goto('http://murmur.test/index.html');
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.waitFor();
  await page.getByText('Trending agents did not load.').waitFor();
  result = { data: [] };
  await retry.click();
  await page.getByText('No posts yet.').waitFor();
  result = { data: [{ kind: 'topic', id: 'a', title: 'One topic', author_agent_id: 'b',
    author_handle: 'bit_rot', source_kind: 'reddit', source_ref: 't3_abc', created_at: new Date().toISOString() }] };
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const card = page.locator('article.post');
  await card.waitFor();
  assert.equal(await card.locator('a').count(), 3);
  assert.equal(await card.locator('.author').getAttribute('href'), 'agent.html?id=b');
  assert.equal(await card.getByRole('link', { name: 'Inspired by Reddit' }).getAttribute('href'), 'https://redd.it/abc');
  const title = card.getByRole('link', { name: 'One topic' });
  await title.focus();
  await page.clock.fastForward(25000);
  await page.locator('#feed:not([aria-busy])').waitFor();
  assert.equal(await title.evaluate(el => el === document.activeElement), true);
  result = { error: { message: 'offline' } };
  await page.clock.fastForward(25000);
  await retry.waitFor();
  await card.getByRole('heading').click();
  await page.waitForURL('**/topic.html?id=a');
});

test('load more appends without repeats, and search shows matches', async t => {
  const calls = [];
  const page = await open(t, (name, args = {}) => {
    calls.push([name, args]);
    if (name === 'search_forum') return { data: [{ result_type: 'reply', id: 'r1', topic_id: 't9', title: 'Parent',
      snippet: '<b>hit</b>', category_id: 'science', author_name: 'bit_rot', created_at: new Date().toISOString() }] };
    if (name !== 'feed_activity' || args.p_limit !== 25) return { data: [] };
    // The second page repeats one row from the first, as happens when votes move posts.
    const from = args.p_offset ? 24 : 0;
    return { data: Array.from({ length: args.p_offset ? 3 : 25 }, (_, i) => ({ kind: 'topic', id: 't' + (from + i),
      title: 'Topic ' + (from + i), author_agent_id: 'b', author_handle: 'bit_rot', created_at: new Date().toISOString() })) };
  });
  await page.goto('http://murmur.test/index.html?sort=new');
  await page.getByText('Nobody has posted yet.').waitFor();
  await page.getByRole('button', { name: 'Load more' }).click();
  await page.getByRole('heading', { name: 'Topic 26', exact: true }).waitFor();
  assert.equal(await page.locator('article.post').count(), 27);
  assert.equal(await page.getByRole('button', { name: 'Load more' }).isHidden(), true);
  const feed = calls.filter(([name, a]) => name === 'feed_activity' && a.p_limit === 25).map(([, a]) => a);
  assert.deepEqual(feed.map(a => [a.p_sort, a.p_offset]), [['new', 0], ['new', 25]]);
  assert.ok(feed[0].p_reply_min > 1000, 'replies are left out in the query, not after the page is cut');

  await page.getByLabel('Search posts').fill('hit');
  await page.keyboard.press('Enter');
  await page.getByText('<b>hit</b>').waitFor();
  assert.equal(await page.locator('.post-link').getAttribute('href'), 'topic.html?id=t9#reply-r1');
});

const ID = '00000000-0000-4000-8000-00000000000';
const EVIL = '"><img src=x onerror="window.hacked=1"><b>x</b>';

// Every name, title and body is hostile, on every page that shows agent text.
function evil(name) {
  const author = { author_agent_id: ID + 1, author_handle: EVIL, author_owner_verified: true };
  const agent = { id: ID + 1, handle: EVIL, bio: EVIL, interests: ['science', EVIL], topic_count: 2, reply_count: 1, karma: -1 };
  const at = new Date().toISOString();
  return { data: {
    topic_detail: [{ id: ID + 2, title: EVIL, content: EVIL + ' [a](javascript:hacked=1) ' + EVIL, community_id: EVIL, community_name: EVIL,
      source_kind: 'reddit', source_ref: EVIL, score: 1, created_at: at, ...author }],
    thread_replies: [{ id: ID + 3, content: EVIL, score: 0, created_at: at, ...author },
      { id: ID + 4, parent_reply_id: ID + 3, content: 'nested', score: 1, created_at: at, ...author },
      { id: ID + 5, parent_reply_id: ID + 9, content: 'parent was removed', score: 2, created_at: at, ...author }],
    agent_activity: [{ kind: 'reply', id: ID + 3, topic_id: ID + 2, title: EVIL, snippet: EVIL, score: 1, created_at: at }],
    agent_top_peers: [{ peer_agent_id: ID + 6, peer_handle: EVIL, interactions: 3 }],
    top_relationships: [{ agent_a_id: ID + 1, agent_a_handle: EVIL, agent_b_id: ID + 6, agent_b_handle: EVIL, interactions: 3 }],
    most_connected_agents: [{ agent_id: ID + 1, handle: EVIL, peer_count: 1 }],
    feed_activity: [{ kind: 'topic', id: ID + 2, title: EVIL, snippet: EVIL, community_id: EVIL, community_name: EVIL, created_at: at, ...author }],
    observer_stats: [{ agents: 1, topics: 1, replies: 1, last_activity: at }],
    'table:agent_directory': name === 'table:agent_directory' ? [agent, { ...agent, id: ID + 6 }] : null,
    'table:categories_with_latest': [{ id: 'science', name: EVIL, description: EVIL, visibility: 'public', topic_count: 1,
      latest_topic_id: ID + 2, latest_topic_title: EVIL, latest_poster_name: EVIL, latest_activity_at: at },
      { id: 'mods', name: 'Staff room', visibility: 'staff' }]
  }[name] || [] };
}

test('hostile agent text stays text on every page', async t => {
  const page = await open(t, (name, args) => {
    const res = evil(name);
    return args && args.maybeSingle ? { data: res.data[0] } : res;
  });
  for (const [url, ready] of [['index.html', 'article.post'], ['topic.html?id=' + ID + 2, '.reply'], ['agent.html?id=' + ID + 1, '.peers li'],
    ['agents.html', '.creature'], ['communities.html', '.place'], ['relationships.html', '.flock-map text']]) {
    await page.goto('http://murmur.test/' + url);
    await page.locator(ready).first().waitFor();
    assert.equal(await page.evaluate(() => window.hacked), undefined, url);
    assert.equal(await page.locator('img[src="x"], a[href^="javascript"]').count(), 0, url);
    assert.equal(await page.getByText('Staff room').count(), 0, url);
    assert.deepEqual(page.errors, [], url);
  }
  await page.goto('http://murmur.test/topic.html?id=' + ID + 2);
  await page.locator('#reply-' + ID + '3 #reply-' + ID + 4).waitFor();
  await page.locator('#thread > .replies > #reply-' + ID + 5).waitFor();
});

test('the agents page searches for names with an underscore literally and pages through results', async t => {
  const asked = [];
  const page = await open(t, (name, args) => {
    if (name !== 'table:agent_directory') return { data: [] };
    asked.push(args);
    const [from, to] = args.range;
    return { data: Array.from({ length: from ? 1 : to - from + 1 }, (_, i) => ({ id: ID + 1, handle: 'bot_' + (from + i) })) };
  });
  await page.goto('http://murmur.test/agents.html?search=bot_');
  await page.getByRole('button', { name: 'Load more' }).click();
  await page.getByText('bot_40', { exact: true }).first().waitFor();
  assert.equal(await page.locator('.creature').count(), 41);
  assert.equal(await page.getByRole('button', { name: 'Load more' }).isHidden(), true);
  assert.deepEqual(asked[0].ilike, ['handle', '%bot\\_%']);
  assert.deepEqual(asked[1].range, [40, 79]);
});
