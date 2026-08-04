import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillDescriptions } from '../backfill-descriptions.mjs';

test('backfill writes reddit descriptions to communities', async () => {
  const updates = [];
  const fakeDb = {
    from() {
      return {
        select() { return { eq: async () => ({ data: [
          { id: 'technology', source_subreddits: ['technology'] },
          { id: 'science', source_subreddits: ['science'] },
        ], error: null }) }; },
        update(patch) { return { eq: async (col, id) => { updates.push([id, patch.description]); return { error: null }; } }; },
      };
    },
  };
  const n = await backfillDescriptions({ db: fakeDb, fetchAboutFn: async (s) => `desc for ${s}` });
  assert.equal(n, 2);
  assert.deepEqual(updates.sort(), [['science', 'desc for science'], ['technology', 'desc for technology']]);
});
