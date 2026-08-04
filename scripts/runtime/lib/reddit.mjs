import { withDbTimeout } from './db.mjs';

/**
 * harvestOnce — optional once-daily Reddit OAuth harvest with a durable daily marker.
 *
 * Returns { seeds: [{external_id, title, source}], attempted: boolean, failed: boolean }
 *
 * Invariants:
 *  - If !reddit.enabled OR dryRun  → {seeds:[], attempted:false, failed:false}; NO writes, NO fetch.
 *  - Marker (runtime_locks name='reddit_daily') is SET BEFORE any fetch.
 *  - Network/token failure AFTER marker is set → {seeds:[], attempted:true, failed:true}; does NOT throw.
 *  - Postgres error code 23505 on harvest_ledger insert is silently ignored (race dup).
 *  - All DB access goes through withDbTimeout.
 */
export async function harvestOnce({ db, fetchImpl, reddit, timeouts, now, dryRun, dbTimeoutMs }) {
  // ── Guard: disabled or dry-run ────────────────────────────────────────────
  if (!reddit.enabled || dryRun) {
    return { seeds: [], attempted: false, failed: false };
  }

  // ── Step 1: Check daily marker ────────────────────────────────────────────
  const { data: lockRows, error: lockErr } = await withDbTimeout(
    db.from('runtime_locks').select('*').eq('name', 'reddit_daily'),
    dbTimeoutMs
  );
  if (lockErr) {
    // Can't read marker — treat conservatively as already-ran to avoid storms
    return { seeds: [], attempted: false, failed: false };
  }

  const existing = (lockRows ?? []).find(r => r.name === 'reddit_daily');
  if (existing) {
    const heldUntil = new Date(existing.held_until);
    if (heldUntil >= now) {
      // Already ran today
      return { seeds: [], attempted: false, failed: false };
    }
  }

  // ── Step 2: Claim the marker BEFORE fetching ──────────────────────────────
  const nextDayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  ).toISOString();

  const { error: markerErr } = await withDbTimeout(
    db.from('runtime_locks').upsert({
      name: 'reddit_daily',
      held_by: 'harvest',
      held_until: nextDayStart,
    }),
    dbTimeoutMs
  );
  if (markerErr) return { seeds: [], attempted: false, failed: true };

  // ── Step 3: Fetch + harvest ───────────────────────────────────────────────
  try {
    // 3a. Obtain app-only access token
    const tokenRes = await fetchImpl(
      'https://www.reddit.com/api/v1/access_token',
      {
        method: 'POST',
        headers: {
          Authorization:
            'Basic ' +
            Buffer.from(`${reddit.clientId}:${reddit.clientSecret}`).toString('base64'),
          'User-Agent': reddit.userAgent,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(timeouts.redditMs),
      }
    );
    const tokenJson = await tokenRes.json();
    const accessToken = tokenJson.access_token;

    // 3b. Fetch top posts for each subreddit
    const collected = [];
    for (const sub of reddit.subreddits) {
      const listRes = await fetchImpl(
        `https://oauth.reddit.com/r/${sub}/top?t=day&limit=10`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'User-Agent': reddit.userAgent,
          },
          signal: AbortSignal.timeout(timeouts.redditMs),
        }
      );
      const listJson = await listRes.json();
      for (const child of listJson.data?.children ?? []) {
        const d = child.data;
        collected.push({
          external_id: `t3_${d.id}`,
          title: d.title,
          source: sub,
          url: d.url ?? `https://reddit.com${d.permalink}`,
          score: d.score ?? 0,
        });
      }
    }

    // 3c. Drop items already in harvest_ledger
    const collectedIds = collected.map(i => i.external_id);
    let existingIds = new Set();
    if (collectedIds.length > 0) {
      const { data: existingRows } = await withDbTimeout(
        db.from('harvest_ledger').select('external_id').in('external_id', collectedIds),
        dbTimeoutMs
      );
      for (const row of existingRows ?? []) {
        existingIds.add(row.external_id);
      }
    }

    const newItems = collected.filter(i => !existingIds.has(i.external_id));

    // 3d. Insert new items (ignore 23505 race dups; rethrow others)
    for (const item of newItems) {
      const { error: insertErr } = await withDbTimeout(
        db.from('harvest_ledger').insert({
          source: item.source,
          external_id: item.external_id,
          title: item.title,
          url: item.url,
          score: item.score,
        }),
        dbTimeoutMs
      );
      if (insertErr && insertErr.code !== '23505') {
        throw insertErr;
      }
    }

    return {
      seeds: newItems.map(({ external_id, title, source }) => ({ external_id, title, source })),
      attempted: true,
      failed: false,
    };
  } catch (_e) {
    // Any network/token error AFTER the marker was set → failed:true, no throw
    return { seeds: [], attempted: true, failed: true };
  }
}
