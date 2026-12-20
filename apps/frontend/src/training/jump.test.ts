import assert from 'node:assert/strict';
import { test } from 'node:test';

import { jumpTargets } from './jump.ts';

// A Saturday in ISO week 51.
const TODAY = '2026-12-19';

const dates = (query: string) => jumpTargets(query, TODAY).map(({ date }) => date);

test('a prefix lists every day it can mean', () => {
  assert.deepEqual(
    jumpTargets('t', TODAY).map(({ label }) => label),
    ['Today', 'This week', 'Tuesday this week', 'Thursday this week'],
  );
  assert.deepEqual(dates('thu'), ['2026-12-17']);
  assert.deepEqual(dates('this week'), [TODAY]);
});

test('week numbers go to that week’s Monday in the current year', () => {
  assert.deepEqual(dates('week 1'), ['2025-12-29']);
  assert.deepEqual(dates('w52'), ['2026-12-21']);
  assert.deepEqual(dates('week 54'), []);
});

test('dates parse in numeric and month-name forms, defaulting to the current year', () => {
  for (const query of ['12/3', '12/3/26', '12/03/2026', 'dec 3', 'Dec. 3', '3 december', '2026-12-03']) {
    assert.deepEqual(dates(query), ['2026-12-03'], query);
  }
  assert.deepEqual(jumpTargets('3/1/25', TODAY), [{ label: 'Saturday, Mar 1, 2025', date: '2025-03-01' }]);
  assert.deepEqual(dates('2/30'), []);
  assert.deepEqual(dates('add session'), []);
});
