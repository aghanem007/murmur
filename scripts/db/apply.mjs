import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const { SUPABASE_PROJECT_REF, SUPABASE_ACCESS_TOKEN, SUPABASE_URL } = process.env;
const __dirname = dirname(fileURLToPath(import.meta.url));

export async function runSql(sql) {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${SUPABASE_PROJECT_REF}/database/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SUPABASE_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: sql }),
    }
  );
  if (!res.ok) throw new Error(`SQL failed (${res.status}): ${await res.text()}`);
  return res.json();
}

export default async function applySchema() {
  if (!SUPABASE_PROJECT_REF || !SUPABASE_ACCESS_TOKEN) {
    throw new Error('Missing SUPABASE_PROJECT_REF or SUPABASE_ACCESS_TOKEN — copy .env.example to .env.');
  }
  const PROD_REF = 'dosdtqccclkignnqtjmq';
  if (SUPABASE_PROJECT_REF && SUPABASE_URL && !SUPABASE_URL.includes(SUPABASE_PROJECT_REF)) {
    throw new Error('SUPABASE_URL and SUPABASE_PROJECT_REF disagree — refusing to apply.');
  }
  if (SUPABASE_PROJECT_REF === PROD_REF && process.env.MURMUR_ALLOW_PROD_APPLY !== '1') {
    throw new Error(`Refusing to apply to production (${PROD_REF}) without MURMUR_ALLOW_PROD_APPLY=1.`);
  }
  const schema = await readFile(join(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8');
  await runSql(schema);
  await runSql(`NOTIFY pgrst, 'reload schema';`);
  console.log('Schema applied and PostgREST reloaded.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  applySchema().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
