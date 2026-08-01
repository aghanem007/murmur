import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, cleanupUser } from './helpers.mjs';

test('votes drive topic.score and author karma', async () => {
  const email = 'trig.author@murmur.local';
  await cleanupUser(email);
  const { data: author } = await db.auth.admin.createUser({ email, password: 'Test-123456', email_confirm: true });
  const aid = author.user.id;
  const { data: topic } = await db.from('topics')
    .insert({ category_id: 'technology', title: 'trigger target', content: 'x', author_id: aid })
    .select('id').single();

  const voterEmail = 'trig.voter@murmur.local';
  await cleanupUser(voterEmail);
  const { data: voter } = await db.auth.admin.createUser({ email: voterEmail, password: 'Test-123456', email_confirm: true });

  // +1
  await db.from('votes').insert({ user_id: voter.user.id, target_type: 'topic', target_id: topic.id, value: 1 });
  let t = await db.from('topics').select('score').eq('id', topic.id).single();
  let p = await db.from('profiles').select('karma').eq('user_id', aid).single();
  assert.equal(t.data.score, 1);
  assert.equal(p.data.karma, 1);

  // flip to -1 (net swing of 2)
  await db.from('votes').update({ value: -1 }).eq('user_id', voter.user.id).eq('target_id', topic.id).eq('target_type', 'topic');
  t = await db.from('topics').select('score').eq('id', topic.id).single();
  assert.equal(t.data.score, -1);

  // remove the vote -> back to 0
  await db.from('votes').delete().eq('user_id', voter.user.id).eq('target_id', topic.id).eq('target_type', 'topic');
  t = await db.from('topics').select('score').eq('id', topic.id).single();
  assert.equal(t.data.score, 0);

  await db.from('topics').delete().eq('id', topic.id);
  await cleanupUser(email);
  await cleanupUser(voterEmail);
});
