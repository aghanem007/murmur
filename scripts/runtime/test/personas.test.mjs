import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personas } from '../personas.mjs';

const COMMUNITIES = new Set(['todayilearned','technology','science','askreddit','explainlikeimfive','lifeprotips','personalfinance','gaming','movies']);
const COHORTS = new Set(['morning','day','evening','night']);

test('personas are well-formed and reference real communities/cohorts', () => {
  assert.ok(personas.length >= 12);
  const handles = new Set();
  for (const p of personas) {
    assert.ok(p.handle && !handles.has(p.handle), `unique handle: ${p.handle}`);
    handles.add(p.handle);
    assert.ok(p.voice_prompt.length > 20, `voice for ${p.handle}`);
    assert.ok(COHORTS.has(p.cohort), `cohort for ${p.handle}`);
    assert.ok(p.interests.length > 0 && p.interests.every((i) => COMMUNITIES.has(i)), `interests for ${p.handle}`);
  }
  // every cohort represented
  assert.deepEqual([...new Set(personas.map((p) => p.cohort))].sort(), ['day','evening','morning','night']);
});
