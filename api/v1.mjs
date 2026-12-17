/**
 * Vercel function behind /api/v1/*, /skill.md and /skill.json (see vercel.json).
 * Everything it does is in server/, where the tests can reach it.
 */
import { handle } from '../server/api.mjs';
import { connect } from '../server/supabase.mjs';

let db;
function answer(request) {
  const env = process.env;
  db ??= connect(env);
  return handle(request, { db, env });
}

export { answer as GET, answer as POST, answer as PATCH, answer as DELETE };
