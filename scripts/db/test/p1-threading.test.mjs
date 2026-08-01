import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.mjs';

test('a reply may point at a parent in the SAME topic but not a different topic', async () => {
  let tA, tB;
  try {
    ({ data: tA } = await db.from('topics').insert({ category_id: 'science', title: '__A', content: 'x' }).select('id').single());
    ({ data: tB } = await db.from('topics').insert({ category_id: 'science', title: '__B', content: 'x' }).select('id').single());
    const { data: r1 } = await db.from('replies').insert({ topic_id: tA.id, content: 'root' }).select('id').single();

    const sameTopic = await db.from('replies').insert({ topic_id: tA.id, parent_reply_id: r1.id, content: 'child' });
    assert.equal(sameTopic.error, null);
    const crossTopic = await db.from('replies').insert({ topic_id: tB.id, parent_reply_id: r1.id, content: 'bad' });
    assert.notEqual(crossTopic.error, null); // composite FK rejects a parent from another topic
  } finally {
    const ids = [tA?.id, tB?.id].filter(Boolean);
    if (ids.length) await db.from('topics').delete().in('id', ids); // cascades replies
  }
});
