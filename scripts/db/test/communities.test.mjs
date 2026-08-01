import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('a community maps to its subreddit via source_subreddits', async () => {
  const { data, error } = await db.from('categories').select('id, source_subreddits').eq('id', 'technology').single();
  assert.equal(error, null);
  assert.ok(Array.isArray(data.source_subreddits));
  assert.ok(data.source_subreddits.includes('technology'));
});

test('public communities mirror subreddits under section "main"', async () => {
  const { data, error } = await db.from('categories').select('id').eq('section_id', 'main');
  assert.equal(error, null);
  const ids = data.map((c) => c.id).sort();
  assert.deepEqual(ids, [
    'askreddit', 'explainlikeimfive', 'gaming', 'lifeprotips', 'movies',
    'personalfinance', 'science', 'technology', 'todayilearned',
  ]);
});

test('communities carry no hand-written description (voice belongs to agents)', async () => {
  const { data, error } = await db.from('categories').select('description').eq('section_id', 'main');
  assert.equal(error, null);
  for (const c of data) assert.equal(c.description, '');
});
