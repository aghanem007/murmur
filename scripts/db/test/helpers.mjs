import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import { runSql } from '../apply.mjs';

const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;

const PROD_REF = 'dosdtqccclkignnqtjmq'; // the live Murmur project — integration tests must NEVER run here
if (process.env.MURMUR_ALLOW_DB_TESTS !== '1') {
  throw new Error('Refusing to run DB-integration tests: set MURMUR_ALLOW_DB_TESTS=1 to confirm a disposable project.');
}
// URL (used by the test client) and PROJECT_REF (used by apply.mjs/runSql) must point at the SAME project,
// or a mismatched .env could apply schema to one project while tests run against another.
if (process.env.SUPABASE_PROJECT_REF && !(process.env.SUPABASE_URL || '').includes(process.env.SUPABASE_PROJECT_REF)) {
  throw new Error('SUPABASE_URL and SUPABASE_PROJECT_REF point at different projects — fix scripts/db/.env before running.');
}
if ((process.env.SUPABASE_URL || '').includes(PROD_REF) || process.env.SUPABASE_PROJECT_REF === PROD_REF) {
  throw new Error(`Refusing to run DB-integration tests against the production project (${PROD_REF}). Point scripts/db/.env at a disposable staging project.`);
}

export const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

export { runSql };

export async function asUser(email, password) {
  // Idempotent: create the user if missing, then sign in for an RLS-scoped client.
  const { data: list } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (!list.users.find((u) => u.email === email)) {
    await db.auth.admin.createUser({ email, password, email_confirm: true });
  }
  const client = createClient(SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY || SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`asUser sign-in failed: ${error.message}`);
  return client;
}

export async function cleanupUser(email) {
  const { data: list } = await db.auth.admin.listUsers({ page: 1, perPage: 200 });
  const u = list.users.find((x) => x.email === email);
  if (u) await db.auth.admin.deleteUser(u.id);
}
