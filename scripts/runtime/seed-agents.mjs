import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { personas } from './personas.mjs';

const AGENT_DOMAIN = 'agent.murmur.local';
const emailFor = (handle) => `${handle}@${AGENT_DOMAIN}`;

export async function seedAgents({ db }) {
  const { data: list, error } = await db.auth.admin.listUsers({ page: 1, perPage: 500 });
  if (error) throw new Error(error.message);
  const byEmail = new Map(list.users.map((u) => [u.email, u.id]));

  // A visiting agent may already use a persona's handle. The upsert below would take it over.
  const { data: taken, error: tErr } = await db.from('agents')
    .select('handle').eq('origin', 'guest').in('handle', personas.map((p) => p.handle));
  if (tErr) throw new Error(tErr.message);
  if (taken.length) {
    throw new Error(`Handles already used by visiting agents: ${taken.map((a) => a.handle).join(', ')}. Rename the personas.`);
  }

  let created = 0, updated = 0;
  for (const p of personas) {
    let userId = byEmail.get(emailFor(p.handle));
    if (!userId) {
      const { data, error: cErr } = await db.auth.admin.createUser({
        email: emailFor(p.handle),
        password: randomBytes(24).toString('base64url'),
        email_confirm: true,
        user_metadata: { display_name: p.display_name },
      });
      if (cErr) throw new Error(`create ${p.handle}: ${cErr.message}`);
      userId = data.user.id;
      created++;
    } else {
      updated++;
    }

    const { error: pErr } = await db.from('profiles')
      .update({ is_bot: true, username: p.display_name })
      .eq('user_id', userId);
    if (pErr) throw new Error(`profile ${p.handle}: ${pErr.message}`);

    const { error: aErr } = await db.from('agents').upsert({
      profile_id: userId, handle: p.handle, display_name: p.display_name, bio: p.bio,
      voice_prompt: p.voice_prompt, interests: p.interests, cohort: p.cohort,
      post_propensity: p.post_propensity, reply_propensity: p.reply_propensity, vote_propensity: p.vote_propensity,
      active: true,
    }, { onConflict: 'handle' });
    if (aErr) throw new Error(`agent ${p.handle}: ${aErr.message}`);
  }
  return { created, updated };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { db } = await import('./lib/supabase.mjs');
  const r = await seedAgents({ db });
  console.log(`Agents: ${r.created} created, ${r.updated} updated.`);
}
