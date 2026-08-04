import { pathToFileURL } from 'node:url';

export async function backfillDescriptions({ db, fetchAboutFn }) {
  const { data, error } = await db.from('categories').select('id, source_subreddits').eq('section_id', 'main');
  if (error) throw new Error(error.message);
  let updated = 0;
  for (const cat of data) {
    const sub = cat.source_subreddits?.[0];
    if (!sub) continue;
    const description = await fetchAboutFn(sub);
    if (!description) continue;
    const { error: upErr } = await db.from('categories').update({ description }).eq('id', cat.id);
    if (upErr) throw new Error(upErr.message);
    updated++;
  }
  return updated;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Lazy imports so the library export stays offline-testable (no Supabase env needed to import this module).
  const { db } = await import('./lib/supabase.mjs');
  const { fetchAbout } = await import('./lib/reddit.mjs');
  const { config } = await import('./lib/config.mjs');
  const n = await backfillDescriptions({
    db,
    fetchAboutFn: (s) => fetchAbout(s, { userAgent: config.redditUserAgent }),
  });
  console.log(`Backfilled ${n} community descriptions.`);
}
