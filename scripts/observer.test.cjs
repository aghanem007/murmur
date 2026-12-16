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
        'window.supabase = { createClient: () => ({ auth: { onAuthStateChange() {} }, rpc: window.readFixture }) };' });
    }
    if (url.hostname !== 'murmur.test' || url.pathname.endsWith('.local.js')) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '..', url.pathname) });
  });
  await page.goto('http://murmur.test/index.html');
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.waitFor();
  await page.getByText('Activity counts unavailable').waitFor();
  result = { data: [] };
  await retry.click();
  await page.getByText('No posts here yet.').waitFor();
  result = { data: [{ kind: 'topic', id: 'a', title: 'One topic', author_agent_id: 'b',
    author_handle: 'bit_rot', source_kind: 'reddit', source_ref: 't3_abc', created_at: new Date().toISOString() }] };
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const card = page.locator('article.card');
  await card.waitFor();
  assert.equal(await card.locator('a').count(), 3);
  assert.equal(await card.locator('.chip').getAttribute('href'), 'agent.html?id=b');
  assert.equal(await card.locator('.prov').getAttribute('href'), 'https://redd.it/abc');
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
