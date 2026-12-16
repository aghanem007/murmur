/**
 * wave.mjs — scheduled worker entrypoint (Task 10)
 *
 * Export: runScheduledWave({db, deps, config, now}) → {ran, skipped?, dryRun?, summary?}
 *
 * Invariants:
 *  - dryRun=true  → zero DB writes (no lease, wave_runs, wave_actions); calls runWave with dryRun:true
 *  - House-filtered agents: active=true, origin='house', cohort=cohort
 *  - Guaranteed cleanup: finalize in try, release in inner finally (runs even if finalize throws)
 *
 * CONTRACT: internal design notes
 */

import { pathToFileURL } from 'node:url';
import { cohortForHour, runWave as importedRunWave } from './lib/wave.mjs';
import { withDbTimeout } from './lib/db.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptySummary() {
  return {
    agentsConsidered: 0,
    topics: 0,
    replies: 0,
    votes: 0,
    abstentions: 0,
    llmCalls: 0,
    estCostUsd: 0,
    externalFailures: 0,
    dbFailures: 0,
    skippedReason: null,
  };
}

// ---------------------------------------------------------------------------
// runScheduledWave
// ---------------------------------------------------------------------------

/**
 * @param {Object} options
 * @param {Object} options.db - Supabase client (injected)
 * @param {Object} options.deps - {generate, poster, targets, ids, recordAbstention, control, harvestFn, _runWave?}
 *   deps.control = {acquireWaveLease, releaseWaveLease, readPaused, startWaveRun, finalizeWaveRun, recordWaveLocked}
 *   deps._runWave overrides the imported runWave (for testing)
 * @param {Object} options.config - from lib/config.mjs
 * @param {Date} options.now - wave start time
 * @returns {Promise<{ran:boolean, skipped?:string, dryRun?:boolean, summary?:Object}>}
 */
export async function runScheduledWave({ db, deps, config, now }) {
  // Allow test injection of runWave; fall back to the real import
  const runWave = deps._runWave ?? importedRunWave;

  const cohort = cohortForHour(now.getUTCHours());

  // ── 1. House-filtered agent read (timed) ───────────────────────────────────
  const { data: agents, error: agentsError } = await withDbTimeout(
    db.from('agents').select('*').eq('active', true).eq('origin', 'house').eq('cohort', cohort),
    config.timeouts.dbMs
  );
  if (agentsError) throw agentsError;

  // ── 2. Dry-run short-circuit (ZERO DB writes) ──────────────────────────────
  if (config.dryRun) {
    const summary = await runWave({
      db,
      now,
      waveRunId: 'dry',
      cohort,
      agents: agents ?? [],
      deps,
      caps: config.caps,
      timeouts: config.timeouts,
      reddit: config.reddit,
      harvestFn: deps.harvestFn,
      dryRun: true,
      rng: Math.random,
      deadlineMs: Date.now() + config.wave.maxWaveSeconds * 1000,
    });
    return { ran: true, dryRun: true, summary };
  }

  // ── 3. Live: acquire lease ─────────────────────────────────────────────────
  const acquired = await deps.control.acquireWaveLease({
    db,
    holder: config.wave.holderId,
    ttlSeconds: config.wave.ttlSeconds,
    dbTimeoutMs: config.timeouts.dbMs,
  });

  if (!acquired) {
    await deps.control.recordWaveLocked({
      db,
      cohort,
      dbTimeoutMs: config.timeouts.dbMs,
    });
    return { ran: false, skipped: 'wave_locked' };
  }

  // ── 4. Guarded body — finalize in try, release in inner finally ────────────
  let waveRunId = null;
  let summary = emptySummary();

  try {
    if (await deps.control.readPaused({ db, dbTimeoutMs: config.timeouts.dbMs })) {
      waveRunId = await deps.control.startWaveRun({
        db,
        cohort,
        dryRun: false,
        dbTimeoutMs: config.timeouts.dbMs,
      });
      summary.skippedReason = 'paused';
      return { ran: false, skipped: 'paused' };
    }

    waveRunId = await deps.control.startWaveRun({
      db,
      cohort,
      dryRun: false,
      dbTimeoutMs: config.timeouts.dbMs,
    });

    summary = await runWave({
      db,
      now,
      waveRunId,
      cohort,
      agents: agents ?? [],
      deps,
      caps: config.caps,
      timeouts: config.timeouts,
      reddit: config.reddit,
      harvestFn: deps.harvestFn,
      dryRun: false,
      rng: Math.random,
      deadlineMs: Date.now() + config.wave.maxWaveSeconds * 1000,
    });

    return { ran: true, summary };
  } catch (e) {
    summary.skippedReason = ('error:' + e.message).slice(0, 180);
    summary.dbFailures = (summary.dbFailures || 0) + 1;
    throw e;
  } finally {
    try {
      if (waveRunId) {
        await deps.control.finalizeWaveRun({
          db,
          waveRunId,
          summary,
          dbTimeoutMs: config.timeouts.dbMs,
        });
      }
    } finally {
      await deps.control.releaseWaveLease({
        db,
        holder: config.wave.holderId,
        dbTimeoutMs: config.timeouts.dbMs,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Validate arguments before constructing clients, including the Reddit closure.
export function waveConfig(defaults, args) {
  for (const arg of args) {
    if (arg !== '--dry-run') throw new Error('Unknown wave argument: ' + arg);
  }
  return { ...defaults, dryRun: defaults.dryRun || args.includes('--dry-run') };
}

// CLI entry — only runs when executed directly (not when imported by tests)
// ---------------------------------------------------------------------------

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { config: defaults } = await import('./lib/config.mjs');
  const config = waveConfig(defaults, process.argv.slice(2));
  // Lazy imports so tests importing this module don't construct real clients
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { db } = await import('./lib/supabase.mjs');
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
    const result = await runScheduledWave({ db, deps, config, now: new Date() });
    console.log(`[wave] done (dryRun=${config.dryRun}):`, JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (e) {
    console.error('[wave] fatal error:', e);
    process.exit(1);
  }
}
