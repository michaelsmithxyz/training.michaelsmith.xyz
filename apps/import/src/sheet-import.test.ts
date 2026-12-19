import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildSheetImport, parseYearTab } from './index.ts';

const fixture = (name: string) => ({
  file: name,
  csv: readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'),
});
const spring = fixture('2026-weeks-1-13.csv');
const fall = fixture('2026-weeks-37-53.csv');

test('merging tabs keeps every session, planned detail, and note, and weekly plans match the Σ rows', () => {
  const sheet = buildSheetImport([spring, fall]);
  const [springTab, fallTab] = [parseYearTab(spring.csv), parseYearTab(fall.csv)];

  assert.equal(sheet.args.sessions.length, springTab.sessions.length + fallTab.sessions.length);
  assert.equal(sheet.args.notes.length, springTab.notes.length + fallTab.notes.length);
  assert.deepEqual(sheet.args.workoutTypes, []);
  assert.equal(sheet.weeks.length, 30);
  for (const week of sheet.weeks) {
    assert.ok(Math.abs(week.plannedMiles - (week.totalMiles ?? Number.NaN)) < 0.005, `week of ${week.monday}`);
  }
  const travel = sheet.review.find((item) => item.cell === 'F22');
  assert.deepEqual(travel, {
    file: '2026-weeks-1-13.csv',
    cell: 'F22',
    kind: 'dayNote',
    text: 'Travel',
    message: 'Imported as a day note on 2026-02-13',
  });
});

test('a week that two tabs contain is imported once and listed as a duplicate', () => {
  const changed = { file: 'copy.csv', csv: spring.csv.replace('Weather (X-Train)', 'Snow') };
  const sheet = buildSheetImport([spring, changed, fall]);
  const once = buildSheetImport([spring, fall]);

  assert.deepEqual(sheet.args, once.args);
  const duplicates = sheet.review.filter((item) => item.kind === 'duplicate');
  assert.equal(duplicates.length, 13);
  assert.ok(duplicates.every((item) => item.file === 'copy.csv' && item.cell === null));
  const differing = duplicates.filter((item) => item.message.includes('different content'));
  assert.deepEqual(
    differing.map((item) => item.text),
    ['Week 4'],
  );
});

test('a workout type the seeds lack is created after them, keeping its sheet name', () => {
  const csv = spring.csv.replace('THRESHOLD', 'HILL REPS');
  const sheet = buildSheetImport([{ file: 'hills.csv', csv }]);

  assert.deepEqual(sheet.args.workoutTypes, [{ id: 'hill-reps', name: 'HILL REPS', sortOrder: 11 }]);
  assert.ok(sheet.args.sessions.some((session) => session.planned?.typeId === 'hill-reps'));
});

test('a file that is not a year tab is named in the error', () => {
  assert.throws(() => buildSheetImport([{ file: 'settings.csv', csv: 'a,b\n' }]), /^Error: settings\.csv: /u);
});
