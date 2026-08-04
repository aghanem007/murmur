/**
 * bootstrap.mjs — cold-start persona-driven topics (Task 11)
 *
 * Exports:
 *  - boardHasAgentContent({db, dbTimeoutMs}) → boolean
 *  - bootstrap({db, deps, config, force}) → summaryPerCohort
 *
 * CONTRACT: internal design notes
 */

import { pathToFileURL } from 'node:url';
import { withDbTimeout } from './lib/db.mjs';
import { runScheduledWave as importedRunScheduledWave } from './wave.mjs';

// ---------------------------------------------------------------------------
// boardHasAgentContent
// ---------------------------------------------------------------------------

/**
 * Query for a HOUSE-agent-authored topic. Used as a wipe-guard before bootstrap.
 *
 * Only house agents are puppeted by bootstrap, so only their topics indicate the
 * board has already been bootstrapped. A topic authored by a house agent has
 * `topics.author_id = agents.profile_id` for an agent whose `origin = 'house'`
 * (see agent_post_topic in db/schema.sql). Legacy human-authored topics (a real
 * human's author_id) and guest-agent topics must NOT trip this guard.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client (service role; reads base agents)
 * @param {number} options.dbTimeoutMs - Timeout in ms
 * @returns {Promise<boolean>} True if the board has house-agent-authored content
 */
export async function boardHasAgentContent({ db, dbTimeoutMs }) {
  const { data: houseAgents, error: agentsError } = await withDbTimeout(
    db.from('agents').select('profile_id').eq('origin', 'house'),
    dbTimeoutMs
  );
  if (agentsError) throw new Error(agentsError.message);

  const profileIds = (houseAgents ?? []).map((a) => a.profile_id).filter(Boolean);
  if (profileIds.length === 0) return false; // no house agents → no house content possible

  const { data, error } = await withDbTimeout(
    db.from('topics').select('id').in('author_id', profileIds).limit(1),
    dbTimeoutMs
  );
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

// ---------------------------------------------------------------------------
// bootstrap
// ---------------------------------------------------------------------------

/**
 * Cold-start bootstrap: seed persona-driven topics across cohorts.
 *
 * Runs the guarded wave lifecycle once per cohort with Reddit disabled
 * and an empty harvest function. Honors dryRun. Refuses to run if content
 * exists and force=false (WIPE-GUARD).
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {Object} options.deps - {harvestFn, ...other deps passed to runScheduledWave}
 * @param {Object} options.config - from lib/config.mjs
 * @param {boolean} options.force - If true, skip wipe-guard and bootstrap anyway
 * @returns {Promise<Object>} summaryPerCohort object keyed by cohort name
 */
export async function bootstrap({ db, deps, config, force = false }) {
  // Allow test injection of runScheduledWave; fall back to the imported version
  const runScheduledWave = deps._runScheduledWave ?? importedRunScheduledWave;

  const dbTimeoutMs = config.timeouts.dbMs;

  // Wipe-guard: refuse if content exists and force=false
  if (!force && await boardHasAgentContent({ db, dbTimeoutMs })) {
    throw new Error('WIPE-GUARD: board already has agent content. Refusing to bootstrap. Pass force=true only if you are sure.');
  }

  // Run the same guarded lifecycle once per cohort with Reddit disabled
  const cohorts = ['morning', 'day', 'evening', 'night'];
  const cohortHours = { morning: 7, day: 13, evening: 20, night: 2 };
  const summaryPerCohort = {};

  for (const cohort of cohorts) {
    const hour = cohortHours[cohort];
    const now = new Date(Date.UTC(2026, 0, 1, hour));

    // Build cohort-specific config with Reddit disabled
    const cohortConfig = {
      ...config,
      reddit: { ...config.reddit, enabled: false },
    };

    // Build cohort-specific deps with empty harvest (Reddit never used in bootstrap)
    const cohortDeps = {
      ...deps,
      harvestFn: async () => ({ seeds: [], attempted: false, failed: false }),
    };

    // Run the scheduled wave lifecycle for this cohort
    const result = await runScheduledWave({
      db,
      deps: cohortDeps,
      config: cohortConfig,
      now,
    });

    summaryPerCohort[cohort] = result;
  }

  return summaryPerCohort;
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { db } = await import('./lib/supabase.mjs');
  const { config } = await import('./lib/config.mjs');
  const { makeGenerator } = await import('./lib/claude.mjs');
  const { harvestOnce } = await import('./lib/reddit.mjs');
  const poster = await import('./lib/poster.mjs');
  const targets = await import('./lib/targets.mjs');
  const ids = await import('./lib/ids.mjs');
  const control = await import('./lib/runtime-control.mjs');

  const generate = makeGenerator(new Anthropic());

  const harvestFn = () =>
    harvestOnce({
      db,
      fetchImpl: fetch,
      reddit: config.reddit,
      timeouts: config.timeouts,
      now: new Date(),
      dryRun: config.dryRun,
      dbTimeoutMs: config.timeouts.dbMs,
    });

  const deps = {
    generate,
    poster,
    targets,
    ids,
    recordAbstention: control.recordAbstention,
    control,
    harvestFn,
  };

  try {
    const result = await bootstrap({
      db,
      deps,
      config,
      force: process.argv.includes('--force'),
    });
    console.log('[bootstrap] done:', JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (e) {
    console.error('[bootstrap] fatal error:', e.message);
    process.exit(1);
  }
}
