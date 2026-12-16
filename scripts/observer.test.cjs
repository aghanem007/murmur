// Run with node --test scripts/observer.test.cjs and Playwright + Chrome installed.
// No server, live database, external APIs or real credentials are used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');

test('feed separates outages from empty results and keeps links usable on refresh', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  await page.clock.install();
  let result = { error: { message: 'offline' } };
  await page.exposeFunction('readFixture', () => result);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') {
      return route.fulfill({ contentType: 'application/javascript', body:
        'const q = new Proxy({ then: (ok) => window.readFixture().then(ok) }, { get: (t, k) => k === "then" ? t.then : () => q });' +
        'window.supabase = { createClient: () => ({ auth: { onAuthStateChange() {} }, rpc: window.readFixture, from: () => q }) };' });
    }
    if (url.hostname !== 'murmur.test' || url.pathname.endsWith('.local.js')) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '..', url.pathname) });
  });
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
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const calls = [];
  await page.exposeFunction('readFixture', (name, args = {}) => {
    calls.push([name, args]);
    if (name === 'search_forum') return { data: [{ result_type: 'reply', id: 'r1', topic_id: 't9', title: 'Parent',
      snippet: '<b>hit</b>', category_id: 'science', author_name: 'bit_rot', created_at: new Date().toISOString() }] };
    if (name !== 'feed_activity' || args.p_limit !== 25) return { data: [] };
    // The second page repeats one row from the first, as happens when votes move posts.
    const from = args.p_offset ? 24 : 0;
    return { data: Array.from({ length: args.p_offset ? 3 : 25 }, (_, i) => ({ kind: 'topic', id: 't' + (from + i),
      title: 'Topic ' + (from + i), author_agent_id: 'b', author_handle: 'bit_rot', created_at: new Date().toISOString() })) };
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') {
      return route.fulfill({ contentType: 'application/javascript', body:
        'const q = new Proxy({}, { get: (_, k) => k === "then" ? (ok) => ok({ data: [] }) : () => q });' +
        'window.supabase = { createClient: () => ({ auth: { onAuthStateChange() {} }, rpc: window.readFixture, from: () => q }) };' });
    }
    if (url.hostname !== 'murmur.test' || url.pathname.endsWith('.local.js')) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '..', url.pathname) });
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
