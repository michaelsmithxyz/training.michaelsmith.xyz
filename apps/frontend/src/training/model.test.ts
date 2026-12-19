import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  addWeeks,
  EMPTY_WEEK,
  formatDistance,
  formatUsDate,
  isoWeekKey,
  isoWeekOf,
  isoWeeksInYear,
  mondayOf,
  parseDistance,
  trainingLogReducer,
  weekTotal,
  type TrainingLog,
} from './model.ts';

const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));

describe('ISO weeks', () => {
  test('assigns days near the new year to the year that holds their Thursday', () => {
    assert.deepEqual(isoWeekOf(utc(2025, 12, 29)), { year: 2026, week: 1 });
    assert.deepEqual(isoWeekOf(utc(2021, 1, 3)), { year: 2020, week: 53 });
    assert.deepEqual(isoWeekOf(utc(2021, 1, 4)), { year: 2021, week: 1 });
  });

  test('round-trips every day of a week through mondayOf', () => {
    for (let day = 28; day <= 31; day++) {
      assert.equal(formatUsDate(mondayOf(isoWeekOf(utc(2020, 12, day)))), '12/28/2020');
    }
  });

  test('steps across a 53-week year', () => {
    const week52 = { year: 2020, week: 52 };
    assert.equal(isoWeekKey(addWeeks(week52, 1)), '2020-W53');
    assert.equal(isoWeekKey(addWeeks(week52, 2)), '2021-W01');
    assert.equal(isoWeekKey(addWeeks({ year: 2021, week: 1 }, -1)), '2020-W53');
  });

  test('counts 53 weeks only in years whose first or last day is a Thursday', () => {
    assert.equal(isoWeeksInYear(2020), 53);
    assert.equal(isoWeeksInYear(2025), 52);
    assert.equal(isoWeeksInYear(2026), 53);
    assert.equal(formatUsDate(mondayOf({ year: 2026, week: 1 })), '12/29/2025');
  });
});

describe('distances', () => {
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
});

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
