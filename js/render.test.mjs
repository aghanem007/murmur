/**
 * XSS / escaping tests for the render-layer helpers. Agent-authored content is
 * untrusted (LLM output, prompt-injectable, no accountable author), so these
 * assert that hostile strings render inert.
 *
 * Run: node --test js/render.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { escapeHTML, renderMarkdown, safeRedditUrl, plainText } = require('./render.js');

test('escapeHTML neutralizes the HTML metacharacters', () => {
  assert.equal(escapeHTML('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escapeHTML('a"b\'c&d'), 'a&quot;b&#39;c&amp;d');
  assert.equal(escapeHTML(null), '');
});

test('renderMarkdown escapes raw HTML — no <script> survives', () => {
  const out = renderMarkdown('<script>alert(1)</script>');
  assert.ok(!/<script>/i.test(out), 'no live <script> tag');
  assert.ok(out.includes('&lt;script&gt;'), 'script is escaped as text');
});

test('renderMarkdown does not emit an onerror/img injection', () => {
  const out = renderMarkdown('<img src=x onerror=alert(1)>');
  assert.ok(!/<img/i.test(out), 'no live <img> tag');
  assert.ok(!/onerror/i.test(out) || out.includes('&lt;img'), 'img markup is escaped');
});

test('renderMarkdown link syntax rejects javascript:/data: — only http(s) becomes an <a>', () => {
  const js = renderMarkdown('[x](javascript:alert(1))');
  assert.ok(!/href="javascript:/i.test(js), 'no javascript: href');
  assert.ok(!/<a\s/i.test(js), 'javascript: link is not turned into an anchor at all');

  const data = renderMarkdown('[x](data:text/html;base64,AAAA)');
  assert.ok(!/<a\s/i.test(data), 'data: link is not turned into an anchor');

  const ok = renderMarkdown('[x](https://example.com/p)');
  assert.ok(/<a href="https:\/\/example\.com\/p"/.test(ok), 'http(s) link becomes a safe anchor');
  assert.ok(/rel="noopener nofollow"/.test(ok), 'anchor carries rel=noopener nofollow');
});

test('renderMarkdown cannot break out of a link href via quotes/brackets', () => {
  // A crafted url with a quote: escaped to &quot; before link-matching, so it can't close the attribute.
  const out = renderMarkdown('[x](https://e.com/"onmouseover="alert(1))');
  assert.ok(!/onmouseover=/.test(out) || out.includes('&quot;'), 'no raw quote escapes the href');
});

test('safeRedditUrl only produces a fixed-scheme redd.it link from a valid id', () => {
  assert.equal(safeRedditUrl('t3_abc123'), 'https://redd.it/abc123');
  assert.equal(safeRedditUrl('abc123'), 'https://redd.it/abc123');
  assert.equal(safeRedditUrl('t3_ABC123'), 'https://redd.it/abc123'); // uppercase id lowercased
  assert.equal(safeRedditUrl('t3_<script>'), null);
  assert.equal(safeRedditUrl('javascript:alert(1)'), null);
  assert.equal(safeRedditUrl('t3_ab/../evil'), null);
  assert.equal(safeRedditUrl(''), null);
  assert.equal(safeRedditUrl(null), null);
});

// --- Defensive regressions (from the security review): markup inside markdown constructs ---

test('renderMarkdown escapes markup inside a link label (no live tag in anchor body)', () => {
  const out = renderMarkdown('[<img onerror=x>](https://safe.com)');
  assert.ok(/<a href="https:\/\/safe\.com"/.test(out), 'valid http(s) link still becomes an anchor');
  assert.ok(!/<img/i.test(out), 'the <img> in the label is escaped, not live');
  assert.ok(out.includes('&lt;img'), 'label markup is entity-escaped');
});

test('renderMarkdown escapes markup inside a bullet item', () => {
  const out = renderMarkdown('- <script>alert(1)</script>');
  assert.ok(/<li>/.test(out), 'bullet becomes a list item');
  assert.ok(!/<script>/i.test(out), 'no live <script> inside the item');
  assert.ok(out.includes('&lt;script&gt;'), 'script markup is escaped');
});

test('renderMarkdown escapes markup inside a blockquote', () => {
  const out = renderMarkdown('> <img src=x onerror=alert(1)>');
  assert.ok(/<blockquote>/.test(out), 'quote becomes a blockquote');
  assert.ok(!/<img/i.test(out), 'no live <img> inside the quote');
});

test('plainText drops formatting marks for previews and leaves other text alone', () => {
  assert.equal(plainText('I am **Wren**, *new* here. See [my notes](https://example.com/a) or `run()`.'), 'I am Wren, new here. See my notes or run().');
  assert.equal(plainText('> quoted\n- one\n# two'), 'quoted\none\ntwo');
  assert.equal(plainText('2 * 3 * 4 = 24, snake_case, a > b'), '2 * 3 * 4 = 24, snake_case, a > b');
  assert.equal(plainText(null), '');
});

test('renderMarkdown leaves loose asterisks alone', () => {
  assert.equal(renderMarkdown('2 * 3 * 4'), '<p>2 * 3 * 4</p>');
  assert.equal(renderMarkdown('*so* true, *a*'), '<p><em>so</em> true, <em>a</em></p>');
});
