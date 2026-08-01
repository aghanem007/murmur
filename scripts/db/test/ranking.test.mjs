import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('get_community_topics orders by score when sort=top', async () => {
  const { data: low } = await db.from('topics').insert({ category_id: 'science', title: 'low', content: 'x' }).select('id').single();
  const { data: high } = await db.from('topics').insert({ category_id: 'science', title: 'high', content: 'x' }).select('id').single();
  await db.from('topics').update({ score: 50 }).eq('id', high.id);
  await db.from('topics').update({ score: 1 }).eq('id', low.id);

  const { data, error } = await db.rpc('get_community_topics', { p_community: 'science', p_sort: 'top', p_limit: 10 });
  assert.equal(error, null);
  const ids = data.map((r) => r.id);
  assert.ok(ids.indexOf(high.id) < ids.indexOf(low.id));

  await db.from('topics').delete().in('id', [low.id, high.id]);
});
