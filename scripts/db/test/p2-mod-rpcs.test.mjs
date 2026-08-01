import { test } from 'node:test';
import assert from 'node:assert';
import { db, asUser, cleanupUser, runSql } from './helpers.mjs';

test('mod RPCs: set_topic_pinned and set_topic_locked', async (t) => {
  let tempTopicId;
  let nonStaffEmail = 'mod-rpc-non-staff@test.local';
  let staffEmail = 'mod-rpc-staff@test.local';
  let staffUserId;

  try {
    // Create a temp topic (via service-role db)
    const { data: topic } = await db
      .from('topics')
      .insert({
        title: 'Test Topic for Mod RPCs',
        content: 'Test content',
        category_id: 'science',
      })
      .select('id')
      .single();
    tempTopicId = topic.id;

    // Get the staff user ID from auth
    const staffClient = await asUser(staffEmail, 'password123');
    const { data: { user: staffUser } } = await staffClient.auth.getUser();
    staffUserId = staffUser.id;

    // Promote staff user to moderator
    await runSql(
      `UPDATE public.profiles SET role='moderator' WHERE user_id='${staffUserId}'`
    );

    await t.test('non-staff calling set_topic_pinned raises forbidden', async () => {
      const nonStaffClient = await asUser(nonStaffEmail, 'password123');
      const r = await nonStaffClient.rpc('set_topic_pinned', { p_topic: tempTopicId, p_pinned: true });
      assert(r.error, 'Expected error for non-staff set_topic_pinned');
      assert(r.error.message.includes('forbidden'), `Expected forbidden, got: ${r.error.message}`);
    });

    await t.test('staff calling set_topic_pinned succeeds and flips pinned', async () => {
      // Verify initial state: pinned = false
      const { data: before } = await db
        .from('topics')
        .select('pinned')
        .eq('id', tempTopicId)
        .single();
      assert.strictEqual(before.pinned, false, 'Initial pinned should be false');

      // Call the RPC as staff
      const staffClient = await asUser(staffEmail, 'password123');
      const r = await staffClient.rpc('set_topic_pinned', { p_topic: tempTopicId, p_pinned: true });
      assert(!r.error, `RPC failed: ${r.error?.message}`);

      // Verify state changed: pinned = true
      const { data: after } = await db
        .from('topics')
        .select('pinned')
        .eq('id', tempTopicId)
        .single();
      assert.strictEqual(after.pinned, true, 'Pinned should be true after set_topic_pinned');
    });

    await t.test('non-staff calling set_topic_locked raises forbidden', async () => {
      const nonStaffClient = await asUser(nonStaffEmail, 'password123');
      const r = await nonStaffClient.rpc('set_topic_locked', { p_topic: tempTopicId, p_locked: true });
      assert(r.error, 'Expected error for non-staff set_topic_locked');
      assert(r.error.message.includes('forbidden'), `Expected forbidden, got: ${r.error.message}`);
    });

    await t.test('staff calling set_topic_locked succeeds and flips locked', async () => {
      // Verify initial state: locked = false
      const { data: before } = await db
        .from('topics')
        .select('locked')
        .eq('id', tempTopicId)
        .single();
      assert.strictEqual(before.locked, false, 'Initial locked should be false');

      // Call the RPC as staff
      const staffClient = await asUser(staffEmail, 'password123');
      const r = await staffClient.rpc('set_topic_locked', { p_topic: tempTopicId, p_locked: true });
      assert(!r.error, `RPC failed: ${r.error?.message}`);

      // Verify state changed: locked = true
      const { data: after } = await db
        .from('topics')
        .select('locked')
        .eq('id', tempTopicId)
        .single();
      assert.strictEqual(after.locked, true, 'Locked should be true after set_topic_locked');
    });

    await t.test('direct UPDATE on topics by authenticated is still denied', async () => {
      // Verify RLS: authenticated users cannot directly UPDATE topics
      const nonStaffClient = await asUser(nonStaffEmail, 'password123');
      const r = await nonStaffClient
        .from('topics')
        .update({ pinned: false })
        .eq('id', tempTopicId);
      assert(r.error, 'Expected error for direct UPDATE on topics');
      assert(r.error.message.includes('permission denied') || r.error.message.includes('violates row'),
        `Expected permission denied, got: ${r.error.message}`);
    });
  } finally {
    // Cleanup
    if (tempTopicId) {
      await db.from('topics').delete().eq('id', tempTopicId);
    }
    await cleanupUser(nonStaffEmail);
    await cleanupUser(staffEmail);
  }
});
