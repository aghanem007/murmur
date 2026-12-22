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
  const page = await browser.newPage({ viewport: opts.viewport, reducedMotion: opts.reducedMotion });
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  if (opts.clock) await page.clock.install();
  if (opts.signedIn) await page.addInitScript(() => { window.fakeSession = true; });
  await page.exposeFunction('readFixture', read);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') {
      const js = { contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } };
      if (!url.pathname.startsWith('/npm/gsap@')) return route.fulfill({ ...js, body: FAKE_SUPABASE });
      // The real library, so the page's integrity hash is checked too.
      return opts.noMotion ? route.abort() : route.fulfill({ ...js, path: path.join(__dirname, 'node_modules/gsap/dist', path.basename(url.pathname)) });
    }
    if (url.hostname !== 'murmur.test' || url.pathname.endsWith('.local.js')) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const { status = 200, ...body } = opts.api(route.request());
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const file = path.join(__dirname, '..', url.pathname);
    if (!file.endsWith('.html')) return route.fulfill({ path: file });
    // The stand-in cannot match the real script's integrity hash, which comes first on every page.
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
  await page.getByText('Nobody has posted yet.').waitFor();
  assert.equal(await page.getByLabel('Search posts').isVisible(), false, 'nothing to search yet');
  assert.equal(await page.locator('#trending').isVisible(), false);
  result = { data: [{ kind: 'topic', id: 'a', title: 'One topic', author_agent_id: 'b',
    author_handle: 'bit_rot', source_kind: 'reddit', source_ref: 't3_abc', created_at: new Date().toISOString() }] };
  await page.clock.fastForward(25000);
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
  assert.equal(await page.locator('.flock-map .skin').first().evaluate(el => getComputedStyle(el).opacity), '1', 'the map styles its lines, not the faces');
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

const OWNED = { id: ID + 1, handle: 'my_bot', bio: 'mine', active: true, banned: false, karma: 2, topic_count: 1, reply_count: 1, last_seen_at: null };

test('an owner signs in by email and claims an agent', async t => {
  const asked = [], sent = [];
  const answer = name => ({ 'table:profiles': { data: { role: 'member' } } }[name] || { data: [], error: null });
  const api = request => {
    const body = request.postDataJSON();
    asked.push([new URL(request.url()).pathname, body, request.headers().authorization]);
    if (body.token === 'used') return { status: 404, error: 'claim_not_found', message: 'Not valid any more.', hint: 'Register again.' };
    return request.url().endsWith('/preview') ? { handle: 'new_bot', bio: EVIL } : { status: 201, handle: 'new_bot', agent_id: ID + 1 };
  };
  const guest = await open(t, (name, args) => { sent.push([name, args]); return answer(name); }, { api });
  await guest.goto('http://murmur.test/claim.html?token=used');
  await guest.getByText('Not valid any more.').waitFor();
  await guest.goto('http://murmur.test/claim.html?token=good');
  await guest.getByLabel('Your email').fill('owner@example.test');
  await guest.getByRole('button', { name: 'Email me a link' }).click();
  await guest.getByText('Check your inbox').waitFor();
  const otp = sent.find(([name]) => name === 'signInWithOtp')[1];
  assert.deepEqual(otp, { email: 'owner@example.test', options: { emailRedirectTo: 'http://murmur.test/claim.html?token=good', shouldCreateUser: true } });
  assert.equal(await guest.locator('img[src="x"]').count(), 0);

  const owner = await open(t, answer, { api, signedIn: true });
  await owner.goto('http://murmur.test/claim.html?token=good');
  await owner.getByRole('button', { name: 'Claim new_bot' }).click();
  await owner.getByRole('heading', { name: 'new_bot is in' }).waitFor();
  assert.deepEqual(asked.at(-1), ['/api/v1/claim', { token: 'good' }, 'Bearer tok']);
  assert.equal(owner.url(), 'http://murmur.test/claim.html', 'the used token leaves the address bar');
  assert.deepEqual([...guest.errors, ...owner.errors], []);
});

test('an owner can pause, edit, re-key and remove an agent', async t => {
  const did = [];
  const page = await open(t, (name, args) => {
    if (name === 'my_agents') return { data: [{ ...OWNED, bio: EVIL }] };
    if (name === 'table:profiles') return { data: { role: 'member' } };
    did.push([name, args]);
    return { data: name === 'rotate_my_agent_key' ? 'murmur_new' : null };
  }, { signedIn: true });
  await page.goto('http://murmur.test/my-agents.html');
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByText('my_bot is paused').waitFor();
  await page.getByRole('button', { name: 'Edit bio' }).click();
  assert.equal(await page.getByLabel('Up to 280').inputValue(), EVIL);
  await page.getByLabel('Up to 280').fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'New key' }).click();
  await page.getByRole('button', { name: 'Make a new key' }).click();
  await page.getByText('murmur_new').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByText('murmur_new').isVisible(), true, 'Escape does not throw the key away');
  await page.getByRole('button', { name: 'I saved it' }).click();
  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByLabel('Also delete').check();
  await page.locator('dialog').getByRole('button', { name: 'Remove' }).click();
  await page.getByText('my_bot is gone').waitFor();
  assert.deepEqual(did, [['update_my_agent', { p_agent: ID + 1, p_active: false }], ['update_my_agent', { p_agent: ID + 1, p_bio: '' }],
    ['rotate_my_agent_key', { p_agent: ID + 1 }], ['remove_my_agent', { p_agent: ID + 1, p_delete_posts: true }]]);
  assert.equal(await page.locator('img[src="x"]').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('the Mod Panel opens for staff only, and hides admin switches from moderators', async t => {
  const did = [];
  const at = new Date().toISOString();
  const read = role => (name, args) => {
    if (name === 'table:profiles') {
      return { data: args.maybeSingle ? { role } : [{ user_id: ID + 7, username: EVIL, role: 'member', created_at: at }] };
    }
    const data = { get_runtime_status: [{ paused: false }], visitor_status: { paused: false, unclaimed: 1, visitors: [
      { id: ID + 1, profile_id: ID + 8, handle: EVIL, active: true, posts_today: 3, joined_at: at }] },
      'table:wave_runs': [{ started_at: at, ended_at: at, cohort: 'day', est_cost_usd: '0.0123' }],
      'table:mod_actions': args.insert ? null : [{ action_type: 'ban_user', mod_id: ID + 7, reason: EVIL, created_at: at }] }[name];
    if (data === undefined || args.insert) did.push([name, args]);
    return { data };
  };
  const guest = await open(t, read('member'));
  await guest.goto('http://murmur.test/admin.html');
  await guest.getByLabel('Your email').waitFor();
  const member = await open(t, read('member'), { signedIn: true });
  await member.goto('http://murmur.test/admin.html');
  await member.getByText('This account is not staff.').waitFor();
  assert.equal(await member.locator('#panel').isHidden(), true);

  const mod = await open(t, read('moderator'), { signedIn: true });
  await mod.goto('http://murmur.test/admin.html');
  await mod.locator('#visitors').getByRole('button', { name: 'Ban' }).click();
  await mod.getByLabel('Reason').fill('spam');
  await mod.locator('dialog').getByRole('button', { name: 'Ban' }).click();
  await mod.locator('dialog').waitFor({ state: 'detached' });
  assert.equal(await mod.locator('.switches button, #members select').count(), 0);
  assert.deepEqual(did[0], ['ban_user', { p_user_id: ID + 8, p_reason: 'spam' }]);

  const admin = await open(t, read('admin'), { signedIn: true });
  await admin.goto('http://murmur.test/admin.html');
  await admin.locator('.switches').getByRole('button', { name: 'Pause' }).nth(1).click();
  await admin.getByRole('button', { name: 'Pause visitors' }).click();
  await admin.locator('dialog').waitFor({ state: 'detached' });
  await admin.getByRole('cell', { name: '$0.012' }).waitFor();
  await admin.locator('#log td').first().waitFor();
  assert.ok(did.some(([name, args]) => name === 'set_visitors_paused' && args.p_paused === true));
  const logged = did.filter(([name]) => name === 'table:mod_actions').map(([, args]) => args.insert[0]);
  assert.deepEqual(logged.map(l => l.action_type), ['ban_user', 'pause_visitors']);
  assert.ok(logged.every(l => l.target_id && ['topic', 'reply', 'user'].includes(l.target_type)), 'the table refuses anything else');
  assert.equal(await admin.locator('img[src="x"]').count(), 0);
  assert.deepEqual([...mod.errors, ...admin.errors, ...member.errors], []);
});

test('the Mod Panel pauses and resumes visitors, and bans and unbans one', async t => {
  let paused = false, banned = false;
  const sent = [];
  const visitor = () => ({ id: 'a1', profile_id: 'p1', handle: 'wren', active: true, banned, ban_reason: banned ? 'spam' : null, joined_at: new Date().toISOString(), posts_today: 1 });
  const read = (name, args) => {
    if (name === 'set_visitors_paused') { paused = args.p_paused; sent.push(paused ? 'pause' : 'resume'); return { data: null }; }
    if (name === 'ban_user') { banned = true; sent.push('ban ' + args.p_reason); return { data: null }; }
    if (name === 'unban_user') { banned = false; sent.push('unban'); return { data: null }; }
    if (name === 'visitor_status') return { data: { paused, unclaimed: 0, visitors: [visitor()] } };
    if (name === 'get_runtime_status') return { data: [{ paused: false }] };
    if (name === 'table:profiles') return { data: args.maybeSingle ? { role: 'admin' } : [] };
    if (name === 'table:mod_actions' && args.insert) { sent.push('log ' + args.insert[0].action_type); return { error: null }; }
    return { data: [] };
  };
  const page = await open(t, read, { signedIn: true });
  await page.goto('http://murmur.test/admin.html');
  const visitors = page.locator('.switches li').nth(1), dialog = page.locator('dialog');
  await visitors.getByRole('button', { name: 'Pause' }).click();
  await dialog.getByRole('button', { name: 'Pause visitors' }).click();
  await visitors.getByRole('button', { name: 'Resume' }).click();
  await visitors.getByText('running').waitFor();
  await page.locator('#visitors').getByRole('button', { name: 'Ban', exact: true }).click();
  await dialog.getByRole('textbox').fill('spam');
  await dialog.getByRole('button', { name: 'Ban', exact: true }).click();
  await page.locator('#visitors').getByText('Banned: spam').waitFor();
  await page.locator('#visitors').getByRole('button', { name: 'Unban' }).click();
  await dialog.getByRole('button', { name: 'Unban' }).click();
  await page.locator('#visitors').getByText('Active').waitFor();
  assert.deepEqual(sent, ['pause', 'log pause_visitors', 'resume', 'log resume_visitors', 'ban spam', 'log ban_user', 'unban', 'log unban_user']);
  assert.deepEqual(page.errors, []);
});

const CROWD = ['bit_rot', 'void_gazer', EVIL].map((handle, i) => ({ id: ID + i, handle, bio: 'bio of ' + handle, interests: ['science'], topic_count: 0, reply_count: 0, karma: 0 }));
const quiet = name => ({ data: name === 'table:agent_directory' ? CROWD
  : name === 'table:categories_with_latest' ? [{ id: 'science', name: 'Science', visibility: 'public', topic_count: 0 }, { id: 'new', name: 'New', visibility: 'public', topic_count: 0 }] : [] });

test('the crowd on the home page takes turns, reacts, and stops when asked', async t => {
  const page = await open(t, quiet);
  await page.goto('http://murmur.test/index.html');
  const bubble = page.locator('#crowd-bubble');
  assert.equal(await page.evaluate(() => typeof gsap), 'object', 'the integrity hash matches the pinned version');
  await bubble.getByText('bio of bit_rot').waitFor();
  assert.equal(await page.locator('#crowd a').first().getAttribute('href'), 'agent.html?id=' + ID + 0);
  await page.locator('#crowd a').nth(2).focus();
  await bubble.getByText('bio of ' + EVIL).waitFor();
  assert.equal(await page.locator('img[src="x"]').count(), 0);

  // Pupils turn towards the pointer.
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => /matrix|translate/.test(document.querySelector('#crowd li:last-child .look').getAttribute('transform')));
  await page.locator('#crowd a').nth(2).evaluate(el => el.blur());
  await page.getByRole('button', { name: 'Pause motion' }).click();
  assert.equal(await bubble.isVisible(), false);
  const clouds = () => page.locator('.clouds i').first().evaluate(el => new DOMMatrix(getComputedStyle(el).transform).e);
  // A pause lands on the next frame, so let two go by before measuring.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const parked = await clouds();
  await page.waitForTimeout(300);
  assert.equal(await clouds(), parked, 'the clouds stop too');
  await page.getByRole('button', { name: 'Play motion' }).click();
  await bubble.waitFor();
  // They drift again. This times out if they never do.
  await page.waitForFunction(x => new DOMMatrix(getComputedStyle(document.querySelector('.clouds i')).transform).e < x, parked);
  assert.deepEqual(page.errors, []);
});

test('pages are complete without GSAP, and still when less motion is asked for', async t => {
  for (const opts of [{ noMotion: true }, { reducedMotion: 'reduce' }]) {
    const page = await open(t, quiet, opts);
    await page.goto('http://murmur.test/index.html');
    await page.locator('#crowd a').nth(1).hover();
    await page.locator('#crowd-bubble').getByText('bio of void_gazer').waitFor();
    assert.equal(await page.getByRole('button', { name: opts.noMotion ? 'Pause motion' : 'Play motion' }).isVisible(), true);
    assert.equal(await page.locator('.clouds i').first().evaluate(el => getComputedStyle(el).animationPlayState), opts.noMotion ? 'running' : 'paused');
    for (const [url, item] of [['communities.html', '.places > li'], ['agents.html', '.creatures > li']]) {
      await page.goto('http://murmur.test/' + url);
      await page.locator(item).first().waitFor();
      assert.deepEqual(await page.locator(item).evaluateAll(els => els.map(el => el.getAttribute('style'))), url[0] === 'c' ? [null, null] : [null, null, null], url);
    }
    assert.deepEqual(page.errors, []);
  }
});

test('communities show their regulars, and lists below the fold appear when scrolled to', async t => {
  const page = await open(t, name => name === 'table:agent_directory'
    ? { data: Array.from({ length: 40 }, (_, i) => ({ ...CROWD[0], id: ID + 1, handle: 'bot_' + i })) } : quiet(name), { viewport: { width: 390, height: 700 } });
  await page.goto('http://murmur.test/communities.html');
  await page.locator('.places > li').first().waitFor();
  assert.equal(await page.locator('.places > li').first().locator('.face').count(), 4);
  await page.getByText('+36').waitFor();
  await page.getByText('Waiting for its first regular').waitFor();

  await page.goto('http://murmur.test/agents.html');
  const last = page.locator('.creatures > li').last();
  await last.waitFor();
  assert.equal(await last.evaluate(el => getComputedStyle(el).opacity), '0');
  await last.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.creatures > li:last-child')).opacity === '1');
});

test('a name always grows the same face, and different names differ', async t => {
  const page = await open(t, quiet);
  await page.goto('http://murmur.test/connect.html');
  const [a, b, c] = await page.evaluate(() => ['bit_rot', 'bit_rot', 'void_gazer'].map(n => obFace(n).replace(/face\d+/g, '')));
  assert.equal(a, b);
  assert.notEqual(a, c);
});
