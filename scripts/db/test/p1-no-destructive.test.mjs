import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('db/schema.sql contains no data/table-destroying statements', async () => {
  const sql = await readFile(join(root, 'db', 'schema.sql'), 'utf8');
  assert.equal(/\bTRUNCATE\b/i.test(sql), false, 'no TRUNCATE');
  assert.equal(/\bDROP\s+TABLE\b/i.test(sql), false, 'no DROP TABLE');
  assert.equal(/\bDROP\s+SCHEMA\b/i.test(sql), false, 'no DROP SCHEMA');
  // idempotent object drops (DROP POLICY|TRIGGER|FUNCTION|VIEW|INDEX) and scoped DELETE FROM are allowed.
});

test('the legacy seeder can no longer wipe (wipe() is retired, does no deletes)', async () => {
  const seed = await readFile(join(root, 'scripts', 'seed', 'seed.js'), 'utf8');
  const wipe = seed.match(/async function wipe\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(wipe, 'wipe() function present');
  assert.match(wipe[1], /retired/i, 'wipe() throws the retirement error');
  assert.equal(/\.delete\(|\bTRUNCATE\b/i.test(wipe[1]), false, 'wipe() performs no deletes/truncates');
});
