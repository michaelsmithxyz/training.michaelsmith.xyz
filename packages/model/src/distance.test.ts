import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatDistance, metersToMiles, milesToMeters, parseDistance } from './index.ts';

test('parses entered text and rejects invalid values', () => {
  assert.equal(parseDistance(' 6.5mi '), 6.5);
  assert.equal(parseDistance('10'), 10);
  assert.equal(parseDistance(''), null);
  assert.equal(parseDistance('abc'), undefined);
  assert.equal(parseDistance('-3'), undefined);
});

test('formats totals without floating-point noise', () => {
  assert.equal(formatDistance(6.1 + 4.2), '10.3mi');
});

test('converts between miles and meters and back without visible drift', () => {
  assert.equal(milesToMeters(1), 1609.344);
  assert.equal(formatDistance(metersToMiles(milesToMeters(6.2))), '6.2mi');
});
