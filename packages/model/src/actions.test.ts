import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ApplyError,
  EMPTY_STATE,
  apply,
  detailKey,
  diff,
  noteKey,
  parseAction,
  type ActionArgs,
  type ActionBody,
  type Session,
  type TrainingState,
} from './index.ts';

const threshold = {
  id: 'type-threshold',
  name: 'THRESHOLD',
  color: null,
  hidden: false,
  sortOrder: 0,
  archivedAt: null,
};

const tuesday = {
  id: 'session-1',
  date: '2026-03-03',
  position: 0,
  sport: 'run',
  skipped: false,
  notes: '',
} as const;

const tuesdayPlan = {
  sessionId: 'session-1',
  kind: 'planned',
  typeId: 'type-threshold',
  distanceM: 16_093.44,
  durationS: null,
  description: '4x2400 w/ 90"',
  source: 'manual',
  externalId: null,
} as const;

const plannedOnly: TrainingState = {
  ...EMPTY_STATE,
  workoutTypes: new Map([[threshold.id, threshold]]),
  sessions: new Map([[tuesday.id, tuesday]]),
  details: new Map([[detailKey(tuesday.id, 'planned'), tuesdayPlan]]),
};

const withActual: TrainingState = {
  ...plannedOnly,
  details: new Map([
    ...plannedOnly.details,
    [
      detailKey(tuesday.id, 'actual'),
      { ...tuesdayPlan, kind: 'actual', distanceM: 14_000, description: null, source: 'strava', externalId: '123' },
    ],
  ]),
};

/**
 * Applies `action` and then its inverse, checking that the inverse is a valid action, that the
 * original state comes back, and that neither step mutates its input.
 */
function assertInverseRestores(state: TrainingState, action: ActionBody): TrainingState {
  const original = structuredClone(state);
  const applied = apply(state, action);
  assert.deepEqual(state, original);
  assert.ok(applied.inverse, `${action.name} should have an inverse`);

  const stored: unknown = JSON.parse(
    JSON.stringify({ id: 'undo-1', createdAt: '2026-03-04T12:00:00Z', ...applied.inverse }),
  );
  const parsed = parseAction(stored);
  assert.ok(parsed.success, `inverse should be a valid action: ${JSON.stringify(parsed.error?.issues)}`);

  const afterApply = structuredClone(applied.state);
  assert.deepEqual(apply(applied.state, parsed.data).state, original);
  assert.deepEqual(applied.state, afterApply);
  return applied.state;
}

test('creating a session with a plan and then undoing it leaves the state empty', () => {
  const next = assertInverseRestores(EMPTY_STATE, {
    name: 'createSession',
    version: 1,
    args: {
      id: 'session-1',
      date: '2026-03-03',
      position: 0,
      planned: { typeId: 'type-threshold', distanceM: 16_093.44 },
    },
  });
  assert.deepEqual(next.sessions.get('session-1'), { ...tuesday });
  assert.deepEqual(next.details.get(detailKey('session-1', 'planned')), {
    ...tuesdayPlan,
    description: null,
  });
});

test('patching session fields and undoing restores the old values', () => {
  const next = assertInverseRestores(plannedOnly, {
    name: 'patchSession',
    version: 1,
    args: { id: 'session-1', skipped: true, notes: 'Sick' },
  });
  assert.deepEqual(next.sessions.get('session-1'), { ...tuesday, skipped: true, notes: 'Sick' });
});

test('patching an existing detail changes only the given fields and undoes cleanly', () => {
  const next = assertInverseRestores(withActual, {
    name: 'patchDetail',
    version: 1,
    args: { sessionId: 'session-1', kind: 'planned', fields: { distanceM: 12_000, description: null } },
  });
  assert.deepEqual(next.details.get(detailKey('session-1', 'planned')), {
    ...tuesdayPlan,
    distanceM: 12_000,
    description: null,
  });
});

test('patching a detail that does not exist creates it, and undoing removes it', () => {
  const next = assertInverseRestores(plannedOnly, {
    name: 'patchDetail',
    version: 1,
    args: { sessionId: 'session-1', kind: 'actual', fields: { distanceM: 14_000 } },
  });
  assert.equal(next.details.get(detailKey('session-1', 'actual'))?.distanceM, 14_000);
});

test('deleting a detail and undoing restores every column', () => {
  const next = assertInverseRestores(withActual, {
    name: 'deleteDetail',
    version: 1,
    args: { sessionId: 'session-1', kind: 'actual' },
  });
  assert.deepEqual([...next.details.keys()], [detailKey('session-1', 'planned')]);
});

test('deleting a session removes its details, and undoing restores both', () => {
  const next = assertInverseRestores(withActual, {
    name: 'deleteSession',
    version: 1,
    args: { id: 'session-1' },
  });
  assert.equal(next.sessions.size, 0);
  assert.equal(next.details.size, 0);
});

test('diff reports the rows an action wrote, including cascaded detail deletes', () => {
  const deleted = apply(withActual, { name: 'deleteSession', version: 1, args: { id: 'session-1' } });
  assert.deepEqual(
    diff(withActual, deleted.state).map((change) => [change.table, change.after]),
    [
      ['session', null],
      ['session_detail', null],
      ['session_detail', null],
    ],
  );

  const patched = apply(withActual, {
    name: 'patchDetail',
    version: 1,
    args: { sessionId: 'session-1', kind: 'planned', fields: { distanceM: 12_000 } },
  });
  assert.deepEqual(diff(withActual, patched.state), [
    {
      table: 'session_detail',
      before: tuesdayPlan,
      after: { ...tuesdayPlan, distanceM: 12_000 },
    },
  ]);
});

test('a patch that sets current values changes no rows and has an empty inverse', () => {
  const { state, inverse } = apply(plannedOnly, {
    name: 'patchSession',
    version: 1,
    args: { id: 'session-1', notes: '' },
  });
  assert.deepEqual(diff(plannedOnly, state), []);
  assert.deepEqual(inverse, { name: 'patchSession', version: 1, args: { id: 'session-1' } });
});

test('actions that do not fit the state throw ApplyError', () => {
  assert.throws(
    () =>
      apply(plannedOnly, {
        name: 'createSession',
        version: 1,
        args: { id: 'session-1', date: '2026-03-04', position: 0 },
      }),
    ApplyError,
  );
  assert.throws(
    () =>
      apply(EMPTY_STATE, {
        name: 'patchDetail',
        version: 1,
        args: { sessionId: 'missing', kind: 'actual', fields: {} },
      }),
    ApplyError,
  );
  assert.throws(
    () => apply(plannedOnly, { name: 'deleteDetail', version: 1, args: { sessionId: 'session-1', kind: 'actual' } }),
    ApplyError,
  );
  assert.throws(() => apply(EMPTY_STATE, { name: 'deleteSession', version: 1, args: { id: 'missing' } }), ApplyError);
});

test('parseAction accepts a well-formed action and rejects malformed ones', () => {
  const valid = {
    id: '01937f5e-0000-7000-8000-000000000000',
    name: 'patchDetail',
    version: 1,
    createdAt: '2026-03-03T18:30:00.000Z',
    args: { sessionId: 'session-1', kind: 'actual', fields: { distanceM: 14_000, typeId: null } },
  };
  assert.ok(parseAction(valid).success);

  const malformed: Record<string, unknown> = {
    'unknown name': { ...valid, name: 'renameSession' },
    'unsupported version': { ...valid, version: 2 },
    'missing id': { ...valid, id: undefined },
    'bad timestamp': { ...valid, createdAt: 'yesterday' },
    'unknown detail kind': { ...valid, args: { ...valid.args, kind: 'target' } },
    'negative distance': { ...valid, args: { ...valid.args, fields: { distanceM: -1 } } },
    'fractional duration': { ...valid, args: { ...valid.args, fields: { durationS: 1.5 } } },
    'misspelled field': { ...valid, args: { ...valid.args, fields: { distance: 14_000 } } },
    'invalid date': {
      ...valid,
      name: 'createSession',
      args: { id: 'session-2', date: '2026-02-30', position: 0 },
    },
    'unknown sport': {
      ...valid,
      name: 'patchSession',
      args: { id: 'session-1', sport: 'swim' },
    },
  };
  for (const [label, input] of Object.entries(malformed)) {
    assert.equal(parseAction(input).success, false, label);
  }
});

function session(id: string, date: string, position: number): Session {
  return { id, date, position, sport: 'run', skipped: false, notes: '' };
}

/** Tuesday has a double (am, pm) and a strength session; Wednesday has one run. */
const week: TrainingState = {
  ...EMPTY_STATE,
  sessions: new Map(
    [
      session('am', '2026-03-03', 0),
      session('pm', '2026-03-03', 1),
      session('pt', '2026-03-03', 2),
      session('wed', '2026-03-04', 0),
    ].map((row) => [row.id, row]),
  ),
};

/** Lists each day's session ids in position order, failing if a day's positions aren't 0..n-1. */
function dayOrders(state: TrainingState): Record<string, string[]> {
  const days: Record<string, Session[]> = {};
  for (const row of state.sessions.values()) {
    (days[row.date] ??= []).push(row);
  }
  const orders: Record<string, string[]> = {};
  for (const [date, rows] of Object.entries(days)) {
    const ordered = rows.toSorted((a, b) => a.position - b.position);
    assert.deepEqual(
      ordered.map((row) => row.position),
      ordered.map((_, index) => index),
      `positions on ${date} should be unique and dense`,
    );
    orders[date] = ordered.map((row) => row.id);
  }
  return orders;
}

test('moving a session within a day reorders it, and undoing restores the old order', () => {
  const next = assertInverseRestores(week, {
    name: 'moveSession',
    version: 1,
    args: { id: 'am', target: { after: 'pt' } },
  });
  assert.deepEqual(dayOrders(next), { '2026-03-03': ['pm', 'pt', 'am'], '2026-03-04': ['wed'] });
});

test('moving a session to another day renumbers both days, and undoing puts it back', () => {
  const toWednesday = assertInverseRestores(week, {
    name: 'moveSession',
    version: 1,
    args: { id: 'pm', target: { firstOn: '2026-03-04' } },
  });
  assert.deepEqual(dayOrders(toWednesday), { '2026-03-03': ['am', 'pt'], '2026-03-04': ['pm', 'wed'] });

  const toEmptyDay = assertInverseRestores(week, {
    name: 'moveSession',
    version: 1,
    args: { id: 'am', target: { firstOn: '2026-03-05' } },
  });
  assert.deepEqual(dayOrders(toEmptyDay), {
    '2026-03-03': ['pm', 'pt'],
    '2026-03-04': ['wed'],
    '2026-03-05': ['am'],
  });
});

test('moving a session leaves sessions whose date and position stay the same untouched', () => {
  const { state } = apply(week, { name: 'moveSession', version: 1, args: { id: 'pt', target: { after: 'am' } } });
  assert.deepEqual(
    diff(week, state).map((change) => change.after),
    [
      { ...week.sessions.get('pm'), position: 2 },
      { ...week.sessions.get('pt'), position: 1 },
    ],
  );
});

test('moving a session closes gaps and breaks position ties by id', () => {
  const gappy: TrainingState = {
    ...EMPTY_STATE,
    sessions: new Map(
      [session('b', '2026-03-03', 4), session('a', '2026-03-03', 4), session('c', '2026-03-03', 9)].map((row) => [
        row.id,
        row,
      ]),
    ),
  };
  const { state } = apply(gappy, {
    name: 'moveSession',
    version: 1,
    args: { id: 'c', target: { firstOn: '2026-03-03' } },
  });
  assert.deepEqual(dayOrders(state), { '2026-03-03': ['c', 'a', 'b'] });
});

test('moves that two clients make from the same state always leave unique, dense positions when replayed', () => {
  const ids = [...week.sessions.keys()];
  const dates = ['2026-03-03', '2026-03-04', '2026-03-05'];
  const moves: ActionBody[] = ids.flatMap((id) => [
    ...ids
      .filter((after) => after !== id)
      .map((after): ActionBody => ({ name: 'moveSession', version: 1, args: { id, target: { after } } })),
    ...dates.map((firstOn): ActionBody => ({ name: 'moveSession', version: 1, args: { id, target: { firstOn } } })),
  ]);

  for (const first of moves) {
    for (const second of moves) {
      const replayed = apply(apply(week, first).state, second).state;
      const placed = Object.values(dayOrders(replayed)).flat();
      assert.deepEqual(new Set(placed), new Set(ids));
      assert.equal(placed.length, ids.length);
    }
  }
});

test('a move after a missing session or after itself throws ApplyError', () => {
  assert.throws(
    () => apply(week, { name: 'moveSession', version: 1, args: { id: 'am', target: { after: 'missing' } } }),
    ApplyError,
  );
  assert.throws(
    () => apply(week, { name: 'moveSession', version: 1, args: { id: 'am', target: { after: 'am' } } }),
    ApplyError,
  );
  assert.throws(
    () => apply(week, { name: 'moveSession', version: 1, args: { id: 'missing', target: { firstOn: '2026-03-03' } } }),
    ApplyError,
  );
});

test('setting, changing, and clearing a note each undo to the previous body', () => {
  const created = assertInverseRestores(EMPTY_STATE, {
    name: 'setNote',
    version: 1,
    args: { scope: 'week', date: '2026-03-02', body: 'Seattle Tues - Friday' },
  });
  assert.deepEqual([...created.notes.values()], [{ scope: 'week', date: '2026-03-02', body: 'Seattle Tues - Friday' }]);

  const changed = assertInverseRestores(created, {
    name: 'setNote',
    version: 1,
    args: { scope: 'week', date: '2026-03-02', body: 'Seattle Wed - Friday' },
  });
  assert.equal(changed.notes.get(noteKey('week', '2026-03-02'))?.body, 'Seattle Wed - Friday');

  const cleared = assertInverseRestores(created, {
    name: 'setNote',
    version: 1,
    args: { scope: 'week', date: '2026-03-02', body: '' },
  });
  assert.equal(cleared.notes.size, 0);
});

test('a day note and a week note on the same date are separate notes', () => {
  const withWeekNote = apply(EMPTY_STATE, {
    name: 'setNote',
    version: 1,
    args: { scope: 'week', date: '2026-03-02', body: 'Bone stress injury' },
  }).state;
  const both = apply(withWeekNote, {
    name: 'setNote',
    version: 1,
    args: { scope: 'day', date: '2026-03-02', body: 'Travel' },
  }).state;
  assert.equal(both.notes.size, 2);
});

test('parseAction rejects a week note that does not start on a Monday', () => {
  const action = {
    id: 'action-1',
    name: 'setNote',
    version: 1,
    createdAt: '2026-03-03T18:30:00Z',
    args: { scope: 'week', date: '2026-03-02', body: 'Travel' },
  };
  assert.ok(parseAction(action).success);
  assert.ok(parseAction({ ...action, args: { ...action.args, scope: 'day', date: '2026-03-03' } }).success);
  assert.equal(parseAction({ ...action, args: { ...action.args, date: '2026-03-03' } }).success, false);
});

test('creating a workout type fills defaults, and undoing removes it', () => {
  const next = assertInverseRestores(EMPTY_STATE, {
    name: 'upsertWorkoutType',
    version: 1,
    args: { id: 'type-threshold', name: 'THRESHOLD', sortOrder: 0 },
  });
  assert.deepEqual(next.workoutTypes.get('type-threshold'), threshold);
});

test('updating a workout type changes only the given fields, and undoing restores them', () => {
  const next = assertInverseRestores(plannedOnly, {
    name: 'upsertWorkoutType',
    version: 1,
    args: { id: 'type-threshold', name: 'TEMPO', color: '#ff8800', archivedAt: '2026-03-04T12:00:00Z' },
  });
  assert.deepEqual(next.workoutTypes.get('type-threshold'), {
    ...threshold,
    name: 'TEMPO',
    color: '#ff8800',
    archivedAt: '2026-03-04T12:00:00Z',
  });
});

test('workout type upserts that would break the table constraints throw ApplyError', () => {
  const withEasy = apply(plannedOnly, {
    name: 'upsertWorkoutType',
    version: 1,
    args: { id: 'type-easy', name: 'EASY', hidden: true, sortOrder: 1 },
  }).state;
  assert.throws(
    () => apply(withEasy, { name: 'upsertWorkoutType', version: 1, args: { id: 'type-easy', name: 'THRESHOLD' } }),
    ApplyError,
  );
  assert.throws(
    () => apply(withEasy, { name: 'upsertWorkoutType', version: 1, args: { id: 'type-long', sortOrder: 2 } }),
    ApplyError,
  );
  assert.throws(
    () => apply(withEasy, { name: 'deleteWorkoutType', version: 1, args: { id: 'type-threshold' } }),
    ApplyError,
  );
});

const sheetImport = {
  name: 'importSheet',
  version: 1,
  args: {
    workoutTypes: [{ id: 'type-tempo', name: 'TEMPO', sortOrder: 1 }],
    sessions: [
      { id: 'session-1', date: '2026-03-03', position: 0, planned: { typeId: 'type-threshold', distanceM: 16_093.44 } },
      { id: 'session-2', date: '2026-03-04', position: 0, planned: { typeId: 'type-tempo', durationS: 1500 } },
    ],
    notes: [
      { scope: 'week', date: '2026-03-02', body: 'Seattle Tues - Friday' },
      { scope: 'day', date: '2026-03-05', body: 'Travel' },
    ],
  },
} satisfies ActionBody;

test('importing a sheet creates its workout types, sessions, details, and notes, and has no inverse', () => {
  const start: TrainingState = { ...EMPTY_STATE, workoutTypes: plannedOnly.workoutTypes };
  const { state, inverse } = apply(start, sheetImport);

  assert.equal(inverse, null);
  assert.deepEqual(state.workoutTypes.get('type-tempo'), {
    id: 'type-tempo',
    name: 'TEMPO',
    color: null,
    hidden: false,
    sortOrder: 1,
    archivedAt: null,
  });
  assert.equal(state.workoutTypes.get('type-threshold'), threshold);
  assert.deepEqual(state.sessions.get('session-1'), tuesday);
  assert.deepEqual(state.details.get(detailKey('session-1', 'planned')), { ...tuesdayPlan, description: null });
  assert.deepEqual(state.details.get(detailKey('session-2', 'planned'))?.durationS, 1500);
  assert.equal(state.details.size, 2);
  assert.deepEqual(state.notes.get(noteKey('week', '2026-03-02'))?.body, 'Seattle Tues - Friday');
  assert.deepEqual(state.notes.get(noteKey('day', '2026-03-05'))?.body, 'Travel');
});

test('importing a sheet is rejected unless the log has no sessions or notes and every id is new', () => {
  const start: TrainingState = { ...EMPTY_STATE, workoutTypes: plannedOnly.workoutTypes };
  const rejects = (state: TrainingState, args: Partial<ActionArgs<'importSheet'>>) =>
    assert.throws(() => apply(state, { ...sheetImport, args: { ...sheetImport.args, ...args } }), ApplyError);

  rejects(plannedOnly, {});
  rejects(
    { ...start, notes: new Map([[noteKey('day', '2026-01-01'), { scope: 'day', date: '2026-01-01', body: 'x' }]]) },
    {},
  );
  rejects(start, { workoutTypes: [{ id: 'type-threshold', name: 'THRESHOLD 2', sortOrder: 1 }] });
  rejects(start, { workoutTypes: [{ id: 'type-other', name: 'THRESHOLD', sortOrder: 1 }] });
  rejects(start, { sessions: [...sheetImport.args.sessions, { id: 'session-1', date: '2026-03-06', position: 0 }] });
  rejects(start, { notes: [...sheetImport.args.notes, { scope: 'day', date: '2026-03-05', body: 'Weather' }] });
});

test('parseAction validates an import, including its week notes', () => {
  const action = { id: 'import-1', createdAt: '2026-12-19T12:00:00Z', ...sheetImport };
  assert.ok(parseAction(action).success);
  const badNote = { scope: 'week', date: '2026-03-03', body: 'Not a Monday' };
  assert.equal(parseAction({ ...action, args: { ...action.args, notes: [badNote] } }).success, false);
  const emptyNote = { scope: 'day', date: '2026-03-03', body: '' };
  assert.equal(parseAction({ ...action, args: { ...action.args, notes: [emptyNote] } }).success, false);
});
