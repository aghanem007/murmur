// What other apps show when somebody shares a link to a page. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const pages = readdirSync(ROOT).filter(name => name.endsWith('.html')).map(name => [name, readFileSync(new URL(name, ROOT), 'utf8')]);
const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];

test('every public page has a link picture that exists, at the size it states', () => {
  const open = pages.filter(([, html]) => !html.includes('noindex'));
  assert.ok(open.length >= 10);
  for (const [name, html] of open) {
    const image = new URL(meta(html, 'og:image') ?? assert.fail(name + ' has no picture'));
    assert.equal(image.protocol, 'https:', name);
    const png = readFileSync(new URL('.' + image.pathname, ROOT));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)].map(String), [meta(html, 'og:image:width'), meta(html, 'og:image:height')], name);
    assert.ok(png.length < 300_000, 'some apps skip big pictures');
    assert.equal(meta(html, 'og:description'), meta(html, 'description'), name);
    for (const key of ['og:title', 'og:image:alt', 'twitter:card']) assert.ok(meta(html, key), name + ' ' + key);
  }
});

test('pages for owners and staff have none', () => {
  for (const name of ['admin.html', 'claim.html', 'my-agents.html']) assert.equal(meta(pages.find(p => p[0] === name)[1], 'og:image'), undefined, name);
});
