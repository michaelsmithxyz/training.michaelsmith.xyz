import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { isoWeekOf, metersToMiles, milesToMeters } from '@michaelsmithxyz/training-model';

import { parseYearTab, type YearTab } from './index.ts';

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
// Rows 1-40 of the 2026 tab (weeks 1-13, with the Settings columns).
const spring = parseYearTab(fixture('2026-weeks-1-13.csv'));
// The header row plus rows 110-160 of the 2026 tab (weeks 37-53).
const fall = parseYearTab(fixture('2026-weeks-37-53.csv'));

const HEADER = ',Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday,Notes,Settings';

/** The planned sessions and notes dated within the week starting `monday`, in date order. */
function week(tab: YearTab, monday: string) {
  const end = new Date(Date.parse(monday) + 7 * 86_400_000).toISOString().slice(0, 10);
  const inWeek = (date: string) => date >= monday && date < end;
  return {
    sessions: tab.sessions
      .filter((session) => inWeek(session.date))
      .map((session) => {
        const detail = tab.details.find((candidate) => candidate.sessionId === session.id);
        assert.ok(detail, `session ${session.id} has a planned detail`);
        const { typeId, distanceM, durationS, description } = detail;
        return { date: session.date, typeId, distanceM, durationS, description };
      }),
    notes: tab.notes.filter((note) => inWeek(note.date)),
  };
}

const run = (date: string, miles: number | null, typeId = 'easy', description: string | null = null) => ({
  date,
  typeId,
  distanceM: miles === null ? null : milesToMeters(miles),
  durationS: null,
  description,
});

const timed = (date: string, durationS: number, description: string) => ({
  date,
  typeId: 'easy',
  distanceM: null,
  durationS,
  description,
});

test('imports typed and easy sessions with their descriptions', () => {
  assert.deepEqual(week(spring, '2026-01-05'), {
    sessions: [
      run('2026-01-05', 6),
      run('2026-01-06', 8),
      run('2026-01-07', 4),
      run('2026-01-08', 8, 'threshold', '3’ tempo'),
      run('2026-01-09', 4),
      run('2026-01-10', 10, 'long'),
    ],
    notes: [],
  });
});

test('turns description-only cells into day notes and keeps multi-line week notes', () => {
  assert.deepEqual(week(spring, '2026-02-09'), {
    sessions: [
      run('2026-02-09', 9, 'threshold', '30’ tempo'),
      run('2026-02-10', 6),
      run('2026-02-11', 6),
      run('2026-02-12', 9, 'threshold', '6x1200 threshold w/ 90”'),
      run('2026-02-14', 12, 'long'),
    ],
    notes: [
      {
        scope: 'week',
        date: '2026-02-09',
        body: 'Tempo @ 6:10 / mi\n\n6x1200 (loop): (4:17, 4:18, 4:19, 4:22, 4:23, 4:21) ~ 5:55 /mi avg',
      },
      { scope: 'day', date: '2026-02-13', body: 'Travel' },
      { scope: 'day', date: '2026-02-15', body: 'Travel' },
    ],
  });
});

test('imports a race week with descriptions on most days', () => {
  assert.deepEqual(week(spring, '2026-03-23').sessions, [
    run('2026-03-23', 8, 'speed', '5x1k @ ~5k w/ 2’'),
    run('2026-03-24', 6),
    run('2026-03-25', 6, 'easy', 'Strides'),
    run('2026-03-26', 8, 'speed', '6x200 @ 1600'),
    run('2026-03-27', 6),
    run('2026-03-28', 6, 'easy', 'Strides'),
    run('2026-03-29', 3, 'race', 'Spring Classic 5k'),
  ]);
});

test('imports a week with only a week note', () => {
  assert.deepEqual(week(fall, '2026-09-21'), {
    sessions: [],
    notes: [{ scope: 'week', date: '2026-09-21', body: 'Left 4th metatarsal bone stress injury' }],
  });
});

test('imports time-based return-to-run cells as sessions with their total duration', () => {
  assert.deepEqual(week(fall, '2026-12-07').sessions, [
    timed('2026-12-08', 30 * 60, '5x(4’ jg + 2’ walk)'),
    timed('2026-12-10', 30 * 60, '5x(5’ jog + 1’ walk)'),
    timed('2026-12-12', 27 * 60, '3x(8’ jog + 1’ walk)'),
  ]);
  assert.deepEqual(week(fall, '2026-12-28').sessions, [
    timed('2026-12-28', 32 * 60, "2x(15' jog + 1' walk)"),
    timed('2026-12-30', 20 * 60, "20' jog"),
    timed('2027-01-01', 25 * 60, "25' jog"),
    timed('2027-01-03', 30 * 60, "30' jog"),
  ]);
});

test("every week's planned distance matches the sheet's Σ row", () => {
  assert.deepEqual(
    spring.weeks.map((sheetWeek) => sheetWeek.number),
    Array.from({ length: 13 }, (_, index) => index + 1),
  );
  assert.deepEqual(
    fall.weeks.map((sheetWeek) => sheetWeek.number),
    Array.from({ length: 17 }, (_, index) => index + 37),
  );
  for (const tab of [spring, fall]) {
    for (const sheetWeek of tab.weeks) {
      const meters = week(tab, sheetWeek.monday).sessions.reduce((sum, session) => sum + (session.distanceM ?? 0), 0);
      assert.equal(
        Number(metersToMiles(meters).toFixed(2)),
        sheetWeek.totalMiles,
        `week ${sheetWeek.number} (${sheetWeek.monday})`,
      );
      assert.equal(isoWeekOf(new Date(sheetWeek.monday)).week, sheetWeek.number);
    }
  }
});

test('lists the description-only cells it turned into day notes for review', () => {
  assert.deepEqual(spring.review, [
    { cell: 'G13', kind: 'dayNote', text: 'Weather', message: 'Imported as a day note on 2026-01-24' },
    { cell: 'H13', kind: 'dayNote', text: 'Weather (X-Train)', message: 'Imported as a day note on 2026-01-25' },
    { cell: 'F22', kind: 'dayNote', text: 'Travel', message: 'Imported as a day note on 2026-02-13' },
    { cell: 'H22', kind: 'dayNote', text: 'Travel', message: 'Imported as a day note on 2026-02-15' },
    { cell: 'F25', kind: 'dayNote', text: 'Travel', message: 'Imported as a day note on 2026-02-20' },
    { cell: 'G25', kind: 'dayNote', text: 'Travel', message: 'Imported as a day note on 2026-02-21' },
    { cell: 'B28', kind: 'dayNote', text: 'Travel', message: 'Imported as a day note on 2026-02-23' },
  ]);
  assert.deepEqual(fall.review, []);
});

test('reads the Settings workouts list without REST', () => {
  assert.deepEqual(spring.workoutTypeNames, [
    'THRESHOLD',
    'LONG',
    'SPEED',
    'SPECIFIC',
    'SPECIFIC SPEED',
    'SUPPORTIVE SPEED',
    'SPECIFIC ENDURANCE',
    'SUPPORTIVE ENDURANCE',
    'BASE',
    'RACE',
  ]);
  assert.deepEqual(fall.workoutTypeNames, []);
});

test('gives every session a stable UUIDv7-shaped id that sorts by date', () => {
  assert.deepEqual(parseYearTab(fixture('2026-weeks-1-13.csv')), spring);
  const ids = spring.sessions.map((session) => session.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.toSorted(), ids);
  assert.ok(ids.every((id) => /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-8[\da-f]{3}-[\da-f]{12}$/u.test(id)));
  assert.ok(spring.sessions.every((session) => session.position === 0 && session.sport === 'run'));
  assert.ok(spring.details.every((detail) => detail.kind === 'planned' && detail.source === 'sheet'));
});

test('flags guesses and layout problems for review', () => {
  const tab = parseYearTab(
    [
      HEADER,
      'Week 2,REST,REST,TEMPO,,,,,',
      'Σ 20mi,,4mi,8mi,6mi,lots,,',
      '01/05/2026,Rest day,,,,,6x(2’ hard + 30 sec),25′ easy',
      'stray text',
      'Week 3,,,,,,,,',
      'Σ 0mi,,,,,,,',
      '01/13/2026,,,,,,,',
    ].join('\n'),
  );
  assert.deepEqual(
    tab.review.map(({ cell, kind }) => `${cell} ${kind}`),
    ['C2 type', 'D2 type', 'F3 distance', 'G4 duration', 'A3 total', 'A5 layout', 'A8 date'],
  );
  assert.deepEqual(week(tab, '2026-01-05'), {
    sessions: [
      run('2026-01-06', 4),
      run('2026-01-07', 8, 'tempo'),
      run('2026-01-08', 6),
      run('2026-01-09', null),
      run('2026-01-10', null, 'easy', '6x(2’ hard + 30 sec)'),
      { ...run('2026-01-11', null, 'easy', '25′ easy'), durationS: 25 * 60 },
    ],
    notes: [{ scope: 'day', date: '2026-01-05', body: 'Rest day' }],
  });
  // The non-Monday date falls back to a week after the previous block.
  assert.deepEqual(tab.weeks[1], { monday: '2026-01-12', number: 3, totalMiles: 0 });
});

test('rejects text that is not a year tab', () => {
  assert.throws(() => parseYearTab('Date,Distance\n2026-01-05,6'), /not a year tab header/u);
});
