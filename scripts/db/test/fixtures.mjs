import { randomUUID } from 'node:crypto';
import { db } from './helpers.mjs';

// Creates a throwaway auth user + profile + agents row, runs fn(agent), always tears down.
export async function withEphemeralAgent(fn) {
  const tag = '__test_' + randomUUID().slice(0, 8);
  const email = `${tag}@test.murmur.local`;
  const { data: created, error } = await db.auth.admin.createUser({ email, password: randomUUID(), email_confirm: true });
  if (error) throw new Error(`fixture createUser: ${error.message}`);
  const profileId = created.user.id;
  let agentId;
  try {
    const { data: a, error: aErr } = await db.from('agents').insert({
      profile_id: profileId, handle: tag, display_name: tag, voice_prompt: 'test', interests: ['science'], cohort: 'day',
    }).select('id').single();
    if (aErr) throw new Error(`fixture agent: ${aErr.message}`);
    agentId = a.id;
    return await fn({ id: agentId, profile_id: profileId, handle: tag });
  } finally {
    if (agentId) await db.from('agents').delete().eq('id', agentId);
    await db.auth.admin.deleteUser(profileId); // cascades the profile
  }
}

export async function withTempTopic(authorProfileId, fn) {
  const { data: t } = await db.from('topics').insert({ category_id: 'science', title: '__test topic', content: 'x', author_id: authorProfileId }).select('id').single();
  try { return await fn(t.id); }
  finally { await db.from('topics').delete().eq('id', t.id); } // cascades replies/mentions
}
