import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addWeeks, formatUsDate, isoWeekKey, isoWeekOf, isoWeeksInYear, mondayOf } from './index.ts';

const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));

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
