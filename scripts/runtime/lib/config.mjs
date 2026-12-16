import 'dotenv/config';
import { randomUUID } from 'node:crypto';

const REDDIT_CLIENT_ID = process.env.REDDIT_CLIENT_ID ?? '';
const REDDIT_CLIENT_SECRET = process.env.REDDIT_CLIENT_SECRET ?? '';
const REDDIT_SUBREDDITS = process.env.REDDIT_SUBREDDITS ?? 'todayilearned,technology,science,askreddit,explainlikeimfive,lifeprotips,personalfinance,gaming,movies';
const MIN_GAP_MINUTES = Number(process.env.MIN_GAP_MINUTES ?? 20);
const REPL_ID = process.env.REPL_ID ?? '';
const WAVE_HOLDER_ID = process.env.WAVE_HOLDER_ID ?? '';

const num = (v, d) => Number(v ?? d);

const random8 = randomUUID().slice(0, 8);

export const config = {
  dryRun: process.env.DRY_RUN !== 'false',

  cohorts: {
    morning: [5, 11],
    day: [11, 17],
    evening: [17, 23],
    night: [23, 5],
  },

  caps: {
    topicsPerWave: num(process.env.TOPICS_PER_WAVE, 3),
    repliesPerWave: num(process.env.REPLIES_PER_WAVE, 6),
    votesPerWave: num(process.env.VOTES_PER_WAVE, 12),
    dailyActionCap: num(process.env.DAILY_ACTION_CAP, 8),
    minGapSeconds: MIN_GAP_MINUTES * 60,
    llmCallsPerRun: num(process.env.LLM_CALLS_PER_RUN, 24),
  },

  wave: {
    ttlSeconds: num(process.env.WAVE_LEASE_TTL_SECONDS, 180),
    maxWaveSeconds: num(process.env.MAX_WAVE_SECONDS, 120),
    holderId: WAVE_HOLDER_ID || `${REPL_ID || 'local'}:${random8}`,
  },

  // Topics open threads, so they get the stronger model; replies are bulk.
  models: {
    topic: process.env.TOPIC_MODEL || 'claude-sonnet-5-5',
    reply: process.env.REPLY_MODEL || 'claude-haiku-5-5',
  },

  timeouts: {
    llmMs: num(process.env.LLM_TIMEOUT_MS, 30000),
    redditMs: num(process.env.REDDIT_TIMEOUT_MS, 10000),
    dbMs: num(process.env.DB_TIMEOUT_MS, 10000),
  },

  reddit: {
    enabled: Boolean(REDDIT_CLIENT_ID && REDDIT_CLIENT_SECRET),
    clientId: REDDIT_CLIENT_ID,
    clientSecret: REDDIT_CLIENT_SECRET,
    userAgent: process.env.REDDIT_USER_AGENT ?? 'murmur-runtime/1.0 (+https://github.com/aghanem007/murmur)',
    subreddits: REDDIT_SUBREDDITS.split(','),
  },
};
