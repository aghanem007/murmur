import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../lib/config.mjs';

test('config exposes the CONTRACT shape', () => {
  assert.equal(typeof config.dryRun, 'boolean');
  assert.ok(config.dryRun === true || config.dryRun === false);
});

test('config.cohorts has the correct hour ranges', () => {
  assert.deepEqual(config.cohorts.morning, [5, 11]);
  assert.deepEqual(config.cohorts.day, [11, 17]);
  assert.deepEqual(config.cohorts.evening, [17, 23]);
  assert.deepEqual(config.cohorts.night, [23, 5]);
});

test('config.caps has correct defaults', () => {
  assert.equal(config.caps.topicsPerWave, 3);
  assert.equal(config.caps.repliesPerWave, 6);
  assert.equal(config.caps.votesPerWave, 12);
  assert.equal(config.caps.dailyActionCap, 8);
  assert.equal(config.caps.minGapSeconds, 1200);
  assert.equal(config.caps.llmCallsPerRun, 24);
});

test('config.wave.ttlSeconds > config.wave.maxWaveSeconds', () => {
  assert.ok(config.wave.ttlSeconds > config.wave.maxWaveSeconds);
  assert.equal(config.wave.ttlSeconds, 180);
  assert.equal(config.wave.maxWaveSeconds, 120);
});

test('config.wave.holderId is a string with expected format', () => {
  assert.equal(typeof config.wave.holderId, 'string');
  assert.ok(config.wave.holderId.length > 0);
});

test('config.timeouts have correct defaults', () => {
  assert.equal(typeof config.timeouts.llmMs, 'number');
  assert.equal(typeof config.timeouts.redditMs, 'number');
  assert.equal(typeof config.timeouts.dbMs, 'number');
  assert.equal(config.timeouts.llmMs, 30000);
  assert.equal(config.timeouts.redditMs, 10000);
  assert.equal(config.timeouts.dbMs, 10000);
});

test('config.reddit.enabled defaults to false when no credentials', () => {
  assert.equal(typeof config.reddit.enabled, 'boolean');
  // With no REDDIT_CLIENT_ID/SECRET in env, should be false
  assert.equal(config.reddit.enabled, false);
});

test('config.reddit has all required fields', () => {
  assert.equal(typeof config.reddit.clientId, 'string');
  assert.equal(typeof config.reddit.clientSecret, 'string');
  assert.equal(typeof config.reddit.userAgent, 'string');
  assert.ok(Array.isArray(config.reddit.subreddits));
  assert.ok(config.reddit.subreddits.length > 0);
});

test('config.caps.dailyActionCap is env-overridable', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { dirname } = await import('node:path');
  const testDir = dirname(fileURLToPath(import.meta.url));
  const runtimeDir = dirname(testDir);

  const result = spawnSync(process.execPath, [
    '-e',
    `import { config } from './lib/config.mjs'; console.log(JSON.stringify(config.caps.dailyActionCap));`
  ], {
    cwd: runtimeDir,
    env: { ...process.env, DAILY_ACTION_CAP: '99' },
    encoding: 'utf-8'
  });

  assert.equal(result.status, 0, `Child process failed: ${result.stderr}`);
  const value = JSON.parse(result.stdout.trim());
  assert.equal(value, 99, `Expected DAILY_ACTION_CAP=99 to override default of 8`);
});
