import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionKeyFor } from '../lib/ids.mjs';

test('actionKeyFor produces a deterministic v5-shaped UUID', () => {
  const key = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('actionKeyFor returns the same key for identical inputs (idempotent)', () => {
  const key1 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  const key2 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  assert.equal(key1, key2);
});

test('actionKeyFor produces different keys for different waveRunIds (wave-run-scoped)', () => {
  const key1 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  const key2 = actionKeyFor('wave-456', 'agent-1', 'reply', 'target-1');
  assert.notEqual(key1, key2, 'different waveRunIds must produce different keys');
});

test('actionKeyFor produces different keys for different agentIds', () => {
  const key1 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  const key2 = actionKeyFor('wave-123', 'agent-2', 'reply', 'target-1');
  assert.notEqual(key1, key2);
});

test('actionKeyFor produces different keys for different kinds', () => {
  const key1 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  const key2 = actionKeyFor('wave-123', 'agent-1', 'topic', 'target-1');
  assert.notEqual(key1, key2);
});

test('actionKeyFor produces different keys for different targetKeys', () => {
  const key1 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-1');
  const key2 = actionKeyFor('wave-123', 'agent-1', 'reply', 'target-2');
  assert.notEqual(key1, key2);
});

test('actionKeyFor version nibble is 5', () => {
  const key = actionKeyFor('wave-123', 'agent-1', 'topic', 'originate');
  const parts = key.split('-');
  assert.equal(parts[2][0], '5', 'version nibble must be 5');
});

test('actionKeyFor variant nibble is [89ab]', () => {
  const key = actionKeyFor('wave-123', 'agent-1', 'vote', 'target-1');
  const parts = key.split('-');
  const variantNibble = parts[3][0];
  assert.ok(['8', '9', 'a', 'b'].includes(variantNibble), `variant nibble must be one of [89ab], got ${variantNibble}`);
});

test('actionKeyFor works with various input kinds (skip, vote, reply, topic)', () => {
  const kinds = ['skip', 'vote', 'reply', 'topic'];
  kinds.forEach(kind => {
    const key = actionKeyFor('wave-123', 'agent-1', kind, 'target-1');
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

test('actionKeyFor with topic kind and originate targetKey', () => {
  const key = actionKeyFor('wave-123', 'agent-1', 'topic', 'originate');
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('actionKeyFor with skip kind and none targetKey', () => {
  const key = actionKeyFor('wave-123', 'agent-1', 'skip', 'none');
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
