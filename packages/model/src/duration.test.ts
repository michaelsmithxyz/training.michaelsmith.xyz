import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatDuration, parseDuration } from './index.ts';

test('parses minutes, m:ss, and h:mm:ss, and rejects invalid times', () => {
  assert.equal(parseDuration('45'), 2700);
  assert.equal(parseDuration(' 45:30 '), 2730);
  assert.equal(parseDuration('1:02:30'), 3750);
  assert.equal(parseDuration(''), null);
  assert.equal(parseDuration('1:75:00'), undefined);
  assert.equal(parseDuration('45:61'), undefined);
  assert.equal(parseDuration('fast'), undefined);
});

test('formats times so they parse back to the same value', () => {
  assert.equal(formatDuration(2730), '45:30');
  assert.equal(formatDuration(3750), '1:02:30');
  assert.equal(parseDuration(formatDuration(3750)), 3750);
});
