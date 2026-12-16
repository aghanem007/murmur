import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('db/schema.sql contains no data/table-destroying statements', async () => {
  const sql = await readFile(join(root, 'db', 'schema.sql'), 'utf8');
  // Taking the TRUNCATE privilege away is fine; running one is not.
  assert.equal(/\bTRUNCATE\b/i.test(sql.replace(/\bREVOKE\b[^;]*;/gi, '')), false, 'no TRUNCATE');
  assert.equal(/\bDROP\s+TABLE\b/i.test(sql), false, 'no DROP TABLE');
  assert.equal(/\bDROP\s+SCHEMA\b/i.test(sql), false, 'no DROP SCHEMA');
  // idempotent object drops (DROP POLICY|TRIGGER|FUNCTION|VIEW|INDEX) and scoped DELETE FROM are allowed.
});
