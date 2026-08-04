import { withDbTimeout } from './db.mjs';

/**
 * acquireWaveLease attempts to acquire a single wave lease via RPC.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.holder - Lease holder identifier
 * @param {number} options.ttlSeconds - Lease time-to-live in seconds
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<boolean>} True if lease acquired, false if already held
 * @throws {Error} If the RPC call errors
 */
export async function acquireWaveLease({ db, holder, ttlSeconds, dbTimeoutMs }) {
  const { data, error } = await withDbTimeout(
    db.rpc('acquire_wave_lease', { p_holder: holder, p_ttl_seconds: ttlSeconds }),
    dbTimeoutMs
  );
  if (error) throw error;
  return data === true;
}

/**
 * releaseWaveLease releases a wave lease via RPC.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.holder - Lease holder identifier
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<void>}
 * @throws {Error} If the RPC call errors
 */
export async function releaseWaveLease({ db, holder, dbTimeoutMs }) {
  const { error } = await withDbTimeout(
    db.rpc('release_wave_lease', { p_holder: holder }),
    dbTimeoutMs
  );
  if (error) throw error;
}

/**
 * readPaused reads the runtime_settings table directly (service_role access).
 * Must read the table directly, not call get_runtime_status RPC (which is staff-gated).
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<boolean>} The paused flag value (defaults to false if not set)
 * @throws {Error} If the select errors
 */
export async function readPaused({ db, dbTimeoutMs }) {
  const { data, error } = await withDbTimeout(
    db.from('runtime_settings').select('paused').eq('id', 1).single(),
    dbTimeoutMs
  );
  if (error) throw error;
  return Boolean(data?.paused);
}

/**
 * startWaveRun creates a new wave_runs row and returns its id.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.cohort - Cohort name (morning/day/evening/night)
 * @param {boolean} options.dryRun - Dry run flag (stored as dry_run)
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<string>} The inserted wave_run id
 * @throws {Error} If the insert errors
 */
export async function startWaveRun({ db, cohort, dryRun, dbTimeoutMs }) {
  const { data, error } = await withDbTimeout(
    db
      .from('wave_runs')
      .insert({ cohort, dry_run: dryRun })
      .select('id')
      .single(),
    dbTimeoutMs
  );
  if (error) throw error;
  return data.id;
}

/**
 * finalizeWaveRun updates a wave_runs row with summary stats and ended_at timestamp.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.waveRunId - Wave run id to finalize
 * @param {Object} options.summary - Summary statistics
 * @param {number} options.summary.agentsConsidered - Agents considered in the wave
 * @param {number} options.summary.topics - Topics created
 * @param {number} options.summary.replies - Replies created
 * @param {number} options.summary.votes - Votes cast
 * @param {number} options.summary.abstentions - Abstentions recorded
 * @param {number} options.summary.llmCalls - LLM calls made
 * @param {number} options.summary.estCostUsd - Estimated cost in USD
 * @param {number} options.summary.externalFailures - External (e.g., Reddit) failures
 * @param {number} options.summary.dbFailures - Database failures
 * @param {string|null} options.summary.skippedReason - Reason wave was skipped (null if completed)
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<void>}
 * @throws {Error} If the update errors
 */
export async function finalizeWaveRun({ db, waveRunId, summary, dbTimeoutMs }) {
  const { data, error } = await withDbTimeout(
    db
      .from('wave_runs')
      .update({
        ended_at: new Date().toISOString(),
        agents_considered: summary.agentsConsidered,
        topics: summary.topics,
        replies: summary.replies,
        votes: summary.votes,
        abstentions: summary.abstentions,
        llm_calls: summary.llmCalls,
        est_cost_usd: summary.estCostUsd,
        external_failures: summary.externalFailures,
        db_failures: summary.dbFailures,
        skipped_reason: summary.skippedReason ?? null,
      })
      .eq('id', waveRunId),
    dbTimeoutMs
  );
  if (error) throw error;
}

/**
 * recordWaveLocked inserts a wave_runs row marked as locked (skipped_reason='wave_locked').
 * Used when the wave lease could not be acquired.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.cohort - Cohort name
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<void>}
 * @throws {Error} If the insert errors
 */
export async function recordWaveLocked({ db, cohort, dbTimeoutMs }) {
  const { data, error } = await withDbTimeout(
    db.from('wave_runs').insert({
      cohort,
      dry_run: false,
      ended_at: new Date().toISOString(),
      skipped_reason: 'wave_locked',
    }),
    dbTimeoutMs
  );
  if (error) throw error;
}

/**
 * recordAbstention inserts a wave_actions row with action='skip' for an agent's skipped action.
 * Idempotent: ignores Postgres error code 23505 (unique constraint / duplicate key).
 * Other errors are rethrown.
 *
 * @param {Object} options
 * @param {Object} options.db - Supabase client
 * @param {string} options.waveRunId - Wave run id
 * @param {Object} options.agent - Agent object with at least an id property
 * @param {string} options.reason - Reason code (e.g., 'abstain', 'no_target')
 * @param {string} options.actionKey - Deterministic action key
 * @param {number} options.dbTimeoutMs - Database timeout in milliseconds
 * @returns {Promise<void>}
 * @throws {Error} If the insert errors with a code other than 23505
 */
export async function recordAbstention({
  db,
  waveRunId,
  agent,
  reason,
  actionKey,
  dbTimeoutMs,
}) {
  const { data, error } = await withDbTimeout(
    db.from('wave_actions').insert({
      action_key: actionKey,
      wave_run_id: waveRunId,
      agent_id: agent.id,
      action: 'skip',
      reason_code: reason,
    }),
    dbTimeoutMs
  );
  // Only ignore Postgres unique constraint errors (code 23505)
  if (error && error.code !== '23505') {
    throw error;
  }
}
