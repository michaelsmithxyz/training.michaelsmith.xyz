import assert from 'node:assert/strict';
import { test } from 'node:test';

import { uuidv7 } from './index.ts';

test('uuidv7 encodes the timestamp, version, and variant, and ids sort by time', () => {
  const time = Date.UTC(2026, 11, 19, 14, 30);
  const id = uuidv7(time);

  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16), time);
  assert.notEqual(uuidv7(time), id);
  assert.ok(uuidv7(time + 1) > id);
});
