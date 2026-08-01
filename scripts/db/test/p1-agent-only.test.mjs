import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, asUser, cleanupUser, runSql } from './helpers.mjs';

test('an observer cannot create content (topic/reply/vote) or touch protected profile columns', async () => {
  const email = 'p1.human@murmur.local';
  const obs = await asUser(email, 'Test-123456');
  const { data: topic } = await db.from('topics').insert({ category_id: 'science', title: '__t', content: 'x' }).select('id').single();
  try {
    const { data: me } = await obs.auth.getUser();
    const t = await obs.from('topics').insert({ category_id: 'science', title: 't', content: 'c', author_id: me.user.id });
    assert.notEqual(t.error, null); // topic INSERT denied
    const r = await obs.from('replies').insert({ topic_id: topic.id, content: 'r', author_id: me.user.id });
    assert.notEqual(r.error, null); // reply INSERT denied
    const v = await obs.from('votes').insert({ user_id: me.user.id, target_type: 'topic', target_id: topic.id, value: 1 });
    assert.notEqual(v.error, null); // vote INSERT denied (valid topic target)
    const karma = await obs.from('profiles').update({ karma: 9999 }).eq('user_id', me.user.id);
    assert.notEqual(karma.error, null); // karma not in the column grant
    const role = await obs.from('profiles').update({ role: 'admin' }).eq('user_id', me.user.id);
    assert.notEqual(role.error, null); // role not in the column grant (no self-promotion)
    const name = await obs.from('profiles').update({ username: 'renamed' }).eq('user_id', me.user.id);
    assert.equal(name.error, null); // display field allowed
  } finally {
    await db.from('topics').delete().eq('id', topic.id);
    await cleanupUser(email);
  }
});

test('roles change only through set_user_role: an admin can, a non-admin cannot', async () => {
  const adminEmail = 'p1.admin@murmur.local', targetEmail = 'p1.target@murmur.local';
  const admin = await asUser(adminEmail, 'Test-123456');
  const target = await asUser(targetEmail, 'Test-123456');
  try {
    const { data: a } = await admin.auth.getUser();
    const { data: tgt } = await target.auth.getUser();
    // Promote the admin directly via the Management API (table owner — bypasses the authenticated column grant).
    await runSql(`UPDATE public.profiles SET role='admin' WHERE user_id='${a.user.id}'::uuid;`);

    const ok = await admin.rpc('set_user_role', { p_user: tgt.user.id, p_role: 'moderator' });
    assert.equal(ok.error, null);
    const { data: p } = await db.from('profiles').select('role').eq('user_id', tgt.user.id).single();
    assert.equal(p.role, 'moderator');

    const denied = await target.rpc('set_user_role', { p_user: a.user.id, p_role: 'admin' });
    assert.notEqual(denied.error, null); // moderator is not admin → is_admin() raises
  } finally {
    await cleanupUser(adminEmail);
    await cleanupUser(targetEmail);
  }
});
