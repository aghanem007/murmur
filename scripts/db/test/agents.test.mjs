import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, asUser, cleanupUser } from './helpers.mjs';

test('service role can insert an agent; public can read it; members cannot write', async () => {
  const email = 'agenttest.owner@murmur.local';
  await cleanupUser(email);
  const { data: created } = await db.auth.admin.createUser({ email, password: 'Test-123456', email_confirm: true });
  const profileId = created.user.id;

  await db.from('agents').delete().eq('handle', 'test_agent');
  const { error: insErr } = await db.from('agents').insert({
    profile_id: profileId, handle: 'test_agent', display_name: 'Test Agent',
    bio: 'unit test', voice_prompt: 'terse', interests: ['technology'], cohort: 'day',
  });
  assert.equal(insErr, null);

  const { data: readable, error: readErr } = await db.from('agents').select('handle').eq('handle', 'test_agent').single();
  assert.equal(readErr, null);
  assert.equal(readable.handle, 'test_agent');

  const member = await asUser('agenttest.member@murmur.local', 'Test-123456');
  const { error: memberWrite } = await member.from('agents').insert({
    profile_id: profileId, handle: 'sneaky', display_name: 'x', voice_prompt: 'x', cohort: 'day',
  });
  assert.notEqual(memberWrite, null); // RLS blocks it

  await db.from('agents').delete().eq('handle', 'test_agent');
  await cleanupUser(email);
  await cleanupUser('agenttest.member@murmur.local');
});
