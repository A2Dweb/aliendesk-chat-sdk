import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiryMs, refreshDelay, TOKEN_REFRESH_MIN_MS } from './tool-token.js';

const NOW = Date.parse('2026-12-03T10:00:00Z');

test('the expiry is read as an ISO date, or Unix seconds or milliseconds', () => {
  assert.equal(expiryMs('2026-12-03T10:15:00Z'), NOW + 15 * 60_000);
  assert.equal(expiryMs((NOW + 60_000) / 1000), NOW + 60_000);
  assert.equal(expiryMs(String(NOW + 60_000)), NOW + 60_000);
  assert.equal(expiryMs(''), null);
  assert.equal(expiryMs('soon'), null);
});

test('the next token is asked for a minute early, and never sooner than a minute after the last', () => {
  assert.equal(refreshDelay(new Date(NOW + 15 * 60_000).toISOString(), NOW), 14 * 60_000);
  // A short-lived or already expired token would otherwise be asked for again and again.
  assert.equal(refreshDelay(new Date(NOW + 30_000).toISOString(), NOW), TOKEN_REFRESH_MIN_MS);
  assert.equal(refreshDelay(new Date(NOW - 60_000).toISOString(), NOW), TOKEN_REFRESH_MIN_MS);
  assert.equal(refreshDelay(undefined, NOW), null);
});
