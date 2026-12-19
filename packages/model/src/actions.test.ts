import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ApplyError,
  EMPTY_STATE,
  apply,
  detailKey,
  diff,
  parseAction,
  type ActionBody,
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
