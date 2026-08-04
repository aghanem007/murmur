import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDbTimeout } from '../lib/db.mjs';

test('withDbTimeout attaches an AbortSignal and awaits the builder', async () => {
  // Create a fake thenable builder that records the signal
  let recordedSignal = null;
  const fakeBuilder = {
    abortSignal(signal) {
      recordedSignal = signal;
      return this; // Return self to be thenable
    },
    then(resolve, reject) {
      // Simulate thenable by calling resolve with a {data, error} result
      resolve({ data: 1, error: null });
    },
  };

  // Call withDbTimeout
  const result = await withDbTimeout(fakeBuilder, 5000);

  // Assert the result contains the expected data
  assert.deepEqual(result, { data: 1, error: null });

  // Assert that a signal was recorded and it's an AbortSignal
  assert.ok(recordedSignal instanceof AbortSignal, 'withDbTimeout must pass an AbortSignal to builder.abortSignal()');
});

test('withDbTimeout uses AbortSignal.timeout with the provided milliseconds', async () => {
  let recordedSignal = null;
  const fakeBuilder = {
    abortSignal(signal) {
      recordedSignal = signal;
      return this;
    },
    then(resolve) {
      resolve({ data: null, error: null });
    },
  };

  await withDbTimeout(fakeBuilder, 3000);

  // The signal should be an AbortSignal created via AbortSignal.timeout
  assert.ok(recordedSignal instanceof AbortSignal);
  // We can't directly check the timeout duration, but we can verify it's not aborted immediately
  assert.equal(recordedSignal.aborted, false, 'signal should not be aborted immediately');
});

test('withDbTimeout propagates Supabase-style {data, error} response', async () => {
  const fakeBuilder = {
    abortSignal(signal) {
      return this;
    },
    then(resolve) {
      resolve({ data: [{ id: 1, name: 'test' }], error: null });
    },
  };

  const result = await withDbTimeout(fakeBuilder, 5000);

  assert.deepEqual(result, { data: [{ id: 1, name: 'test' }], error: null });
});

test('withDbTimeout propagates errors from the builder', async () => {
  const testError = new Error('test error');
  const fakeBuilder = {
    abortSignal(signal) {
      return this;
    },
    then(resolve) {
      resolve({ data: null, error: testError });
    },
  };

  const result = await withDbTimeout(fakeBuilder, 5000);

  assert.equal(result.error, testError);
  assert.equal(result.data, null);
});
