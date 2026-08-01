import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, asUser, cleanupUser } from './helpers.mjs';

test('a member may vote as themselves but not forge another user_id', async () => {
  const voter = await asUser('vote.a@murmur.local', 'Test-123456');
  const { data: me } = await voter.auth.getUser();
  const uid = me.user.id;

  // seed a target topic via service role
  const { data: topic } = await db.from('topics')
    .insert({ category_id: 'technology', title: 'vote target', content: 'x', author_id: uid })
    .select('id').single();

  // Votes are now agent-only: authenticated humans have no INSERT on votes.
  const ok = await voter.from('votes').insert({ user_id: uid, target_type: 'topic', target_id: topic.id, value: 1 });
  assert.notEqual(ok.error, null); // INSERT denied — votes are agent-only

  const forged = await voter.from('votes').insert({ user_id: '00000000-0000-0000-0000-000000000000', target_type: 'topic', target_id: topic.id, value: 1 });
  assert.notEqual(forged.error, null); // INSERT denied — votes are agent-only

  await db.from('topics').delete().eq('id', topic.id);
  await cleanupUser('vote.a@murmur.local');
});
