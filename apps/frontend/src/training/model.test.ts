import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { EMPTY_WEEK, trainingLogReducer, weekTotal, type TrainingLog } from './model.ts';

describe('trainingLogReducer', () => {
  const log: TrainingLog = { weeks: {} };

  test('edits days of a week that had no entry and keeps the weekly total in sync', () => {
    const edited = [
      { day: 0, patch: { distance: 6, workout: 'THRESHOLD', note: 'Strides' } },
      { day: 5, patch: { distance: 10 } },
      { day: 5, patch: { workout: 'LONG' } },
    ] as const;
    const result = edited.reduce(
      (state, { day, patch }) => trainingLogReducer(state, { type: 'updateDay', week: '2026-W02', day, patch }),
      log,
    );

    const week = result.weeks['2026-W02'];
    assert.ok(week);
    assert.deepEqual(week.days[0], { distance: 6, workout: 'THRESHOLD', note: 'Strides' });
    assert.deepEqual(week.days[5], { distance: 10, workout: 'LONG', note: '' });
    assert.equal(weekTotal(week), 16);
    assert.equal(result.weeks['2026-W01'], undefined);
    assert.deepEqual(EMPTY_WEEK.days[0], { distance: null, workout: null, note: '' });
  });
});
