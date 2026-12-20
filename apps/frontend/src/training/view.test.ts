import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { EMPTY_STATE, apply, milesToMeters, type TrainingState } from '@michaelsmithxyz/training-model';

import {
  dayEditActions,
  sessionEditActions,
  typeChoices,
  weekRange,
  weekSessionNotes,
  yearWeeks,
  type DayEdit,
  type DayView,
} from './view.ts';

// 2026-W10 runs from Monday 2026-03-02 to Sunday 2026-03-08.
const BASE = apply(EMPTY_STATE, {
  name: 'importSheet',
  version: 1,
  args: {
    workoutTypes: [
      { id: 'easy', name: 'EASY', sortOrder: 0, hidden: true },
      { id: 'threshold', name: 'THRESHOLD', sortOrder: 1 },
      { id: 'long', name: 'LONG', sortOrder: 2 },
    ],
    sessions: [
      { id: 'mon-easy', date: '2026-03-02', position: 0, planned: { typeId: 'easy', distanceM: milesToMeters(6) } },
      {
        id: 'tue-second',
        date: '2026-03-03',
        position: 1,
        planned: { typeId: 'easy', distanceM: milesToMeters(4), description: 'Shakeout' },
      },
      {
        id: 'tue-first',
        date: '2026-03-03',
        position: 0,
        planned: { typeId: 'threshold', distanceM: milesToMeters(10), description: '4x2400 w/ 90″' },
        actual: { distanceM: milesToMeters(9) },
      },
      { id: 'tue-pt', date: '2026-03-03', position: 2, sport: 'strength', notes: 'Calf raises' },
      {
        id: 'sat-skipped',
        date: '2026-03-07',
        position: 0,
        skipped: true,
        planned: { typeId: 'long', distanceM: milesToMeters(12) },
      },
    ],
    notes: [
      { scope: 'day', date: '2026-03-04', body: 'Travel' },
      { scope: 'week', date: '2026-03-02', body: 'Seattle Tues - Friday' },
      { scope: 'week', date: '2026-03-09', body: 'Taper' },
    ],
  },
}).state;

const choices = typeChoices(BASE.workoutTypes);

function week10(state: TrainingState) {
  const week = yearWeeks(state, 2026, [])[9];
  assert.ok(week, 'Expected 2026 to have a 10th ISO week');
  return week;
}

function dayOf(state: TrainingState, date: string): DayView {
  const day = week10(state).days.find((candidate) => candidate.date === date);
  assert.ok(day, `Expected ${date} in 2026-W10`);
  return day;
}

/** Maps an edit of a day to actions and applies them, returning the actions and the new state. */
function editDay(state: TrainingState, date: string, edit: DayEdit) {
  let next = 0;
  const actions = dayEditActions(dayOf(state, date), edit, choices, () => `new-${(next += 1)}`);
  return { actions, state: actions.reduce((current, action) => apply(current, action).state, state) };
}

describe('yearWeeks', () => {
  test('shows each day’s first session, totals the day’s runs, and sums every run session in the week', () => {
    const week = week10(BASE);
    const [monday, tuesday, wednesday, , , saturday] = week.days;

    assert.equal(week.monday, '2026-03-02');
    assert.equal(week.notes, 'Seattle Tues - Friday');
    // 6 + 9 (the actual overrides the planned 10) + 4; the strength session and skipped long run add nothing.
    assert.equal(week.totalMiles, 19);
    assert.deepEqual([monday.typeId, monday.miles, monday.description], ['easy', 6, '']);
    // Tuesday shows its first session's type and description but the total of its two runs.
    assert.deepEqual(
      tuesday.sessions.map(({ session }) => session.id),
      ['tue-first', 'tue-second', 'tue-pt'],
    );
    assert.deepEqual(
      [tuesday.typeId, tuesday.miles, tuesday.runCount, tuesday.description],
      ['threshold', 13, 2, '4x2400 w/ 90″'],
    );
    assert.deepEqual(tuesday.deviations, [{ plannedMiles: 10, actualMiles: 9 }]);
    assert.equal(tuesday.hasNotes, true);
    assert.equal(tuesday.nextPosition, 3);
    assert.deepEqual([wednesday.sessions, wednesday.miles, wednesday.description], [[], null, 'Travel']);
    assert.equal(wednesday.hasNotes, false);
    // A skipped day shows the distance it skipped, which the week total leaves out.
    assert.deepEqual(
      [saturday.typeId, saturday.skipped, saturday.allRunsSkipped, saturday.miles],
      ['long', true, true, 12],
    );
    assert.equal(yearWeeks(BASE, 2026, [])[10]?.notes, 'Taper');
  });

  test('keeps unchanged weeks as the same objects', () => {
    const before = yearWeeks(BASE, 2026, []);
    const { state } = editDay(BASE, '2026-03-02', { field: 'miles', value: 7 });
    const after = yearWeeks(state, 2026, before);

    assert.notEqual(after[9], before[9]);
    assert.equal(after[9]?.totalMiles, 20);
    assert.ok(after.every((week, i) => i === 9 || week === before[i]));
  });
});

describe('weekRange', () => {
  test('numbers weeks across a year boundary and keeps unchanged weeks as the same objects', () => {
    // 2026 has 53 ISO weeks, so the week after 2026-W52 is 2026-W53, then 2027-W01.
    const before = weekRange(BASE, '2026-12-21', 3, new Map());
    assert.deepEqual(
      before.map((week) => [week.key, week.number, week.monday]),
      [
        ['2026-W52', 52, '2026-12-21'],
        ['2026-W53', 53, '2026-12-28'],
        ['2027-W01', 1, '2027-01-04'],
      ],
    );

    // Each week is the same view yearWeeks gives, and an edit replaces only the week it changes.
    const tenth = weekRange(BASE, '2026-03-02', 2, new Map());
    assert.deepEqual(tenth[0], week10(BASE));
    const { state } = editDay(BASE, '2026-03-02', { field: 'miles', value: 7 });
    const after = weekRange(state, '2026-03-02', 2, new Map(tenth.map((week) => [week.key, week])));
    assert.notEqual(after[0], tenth[0]);
    assert.equal(after[0]?.totalMiles, 20);
    assert.equal(after[1], tenth[1]);
  });
});

describe('weekSessionNotes', () => {
  test('lists the notes of each session that has some, other than strength, labeled by weekday and workout', () => {
    const state = apply(BASE, {
      name: 'patchSession',
      version: 1,
      args: { id: 'tue-first', notes: '9:02, 9:00' },
    }).state;

    assert.deepEqual(
      weekSessionNotes(week10(state), choices).map(({ label, notes }) => [label, notes]),
      [['Tue · THRESHOLD', '9:02, 9:00']],
    );
  });
});

describe('typeChoices', () => {
  test('offers visible types in sort order and selects the hidden type for the blank option', () => {
    assert.deepEqual(
      choices.options.map((type) => type.name),
      ['THRESHOLD', 'LONG'],
    );
    assert.equal(choices.blankId, 'easy');
  });
});

describe('dayEditActions', () => {
  test('a type on an empty day creates a planned session that takes over the day note', () => {
    const { actions, state } = editDay(BASE, '2026-03-04', { field: 'typeId', value: 'threshold' });
    const wednesday = dayOf(state, '2026-03-04');

    assert.deepEqual(
      actions.map((action) => action.name),
      ['createSession', 'setNote'],
    );
    assert.deepEqual([wednesday.typeId, wednesday.description, wednesday.dayNote], ['threshold', 'Travel', '']);
    assert.equal(wednesday.sessions[0]?.planned?.typeId, 'threshold');
  });

  test('a distance on an empty day creates an easy run, and a blank type or distance does nothing', () => {
    const { state } = editDay(BASE, '2026-03-05', { field: 'miles', value: 5 });

    assert.deepEqual([dayOf(state, '2026-03-05').typeId, week10(state).totalMiles], ['easy', 24]);
    assert.deepEqual(editDay(BASE, '2026-03-05', { field: 'typeId', value: 'easy' }).actions, []);
    assert.deepEqual(editDay(BASE, '2026-03-05', { field: 'miles', value: null }).actions, []);
  });

  test('the description of an empty day sets its day note', () => {
    const { state } = editDay(BASE, '2026-03-04', { field: 'description', value: 'Weather' });

    assert.equal(dayOf(state, '2026-03-04').description, 'Weather');
    assert.equal(state.notes.get('day/2026-03-04')?.body, 'Weather');
  });

  test('edits change the actual where it sets the field, else the plan', () => {
    const miles = editDay(BASE, '2026-03-03', { field: 'miles', value: 8 }).state;
    const description = editDay(BASE, '2026-03-03', { field: 'description', value: '3x3200' }).state;
    const [tuesday] = dayOf(miles, '2026-03-03').sessions;
    const [described] = dayOf(description, '2026-03-03').sessions;

    assert.deepEqual([tuesday?.actual?.distanceM, tuesday?.planned?.distanceM], [milesToMeters(8), milesToMeters(10)]);
    assert.deepEqual([described?.planned?.description, described?.actual?.description], ['3x3200', null]);
  });

  test('a session other than the first takes edits of its own', () => {
    const second = dayOf(BASE, '2026-03-03').sessions[1];
    assert.ok(second, 'Expected Tuesday to have a second session');
    const actions = sessionEditActions(second, { field: 'miles', value: 5 }, choices);
    const state = actions.reduce((current, action) => apply(current, action).state, BASE);
    const tuesday = dayOf(state, '2026-03-03');

    assert.deepEqual([tuesday.miles, tuesday.typeId, week10(state).totalMiles], [14, 'threshold', 20]);
  });

  test('clearing everything a session shows deletes it unless it has more to keep', () => {
    const cleared = editDay(BASE, '2026-03-02', { field: 'miles', value: null });
    const blankType = editDay(BASE, '2026-03-04', { field: 'typeId', value: 'threshold' }).state;
    const reverted = editDay(blankType, '2026-03-04', { field: 'description', value: '' });
    const withNotes = editDay(
      apply(BASE, { name: 'patchSession', version: 1, args: { id: 'mon-easy', notes: '7:30 /mi' } }).state,
      '2026-03-02',
      { field: 'miles', value: null },
    );

    assert.deepEqual(cleared.actions, [{ name: 'deleteSession', version: 1, args: { id: 'mon-easy' } }]);
    assert.deepEqual(dayOf(cleared.state, '2026-03-02').sessions, []);
    assert.equal(reverted.actions[0]?.name, 'patchDetail');
    assert.equal(withNotes.actions[0]?.name, 'patchDetail');
    assert.equal(dayOf(withNotes.state, '2026-03-02').miles, null);
  });
});
