import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EMPTY_STATE,
  detailKey,
  effectiveSession,
  type Session,
  type SessionDetail,
  type TrainingState,
} from './index.ts';

const session: Session = {
  id: 'session-1',
  date: '2026-03-03',
  position: 0,
  sport: 'run',
  skipped: false,
  notes: '',
};

const plan: SessionDetail = {
  sessionId: 'session-1',
  kind: 'planned',
  typeId: 'type-threshold',
  distanceM: 16_000,
  durationS: null,
  description: '4x2400 w/ 90"',
  source: 'manual',
  externalId: null,
};

const actual: SessionDetail = {
  sessionId: 'session-1',
  kind: 'actual',
  typeId: null,
  distanceM: null,
  durationS: null,
  description: null,
  source: 'manual',
  externalId: null,
};

function stateWith(sessionRow: Session, ...details: SessionDetail[]): TrainingState {
  return {
    ...EMPTY_STATE,
    sessions: new Map([[sessionRow.id, sessionRow]]),
    details: new Map(details.map((detail) => [detailKey(detail.sessionId, detail.kind), detail])),
  };
}

function effectiveOf(sessionRow: Session, ...details: SessionDetail[]) {
  const { typeId, distanceM, durationS, description } = effectiveSession(stateWith(sessionRow, ...details), sessionRow);
  return { typeId, distanceM, durationS, description };
}

test('a session with only a plan counts as done as planned', () => {
  assert.deepEqual(effectiveOf(session, plan), {
    typeId: 'type-threshold',
    distanceM: 16_000,
    durationS: null,
    description: '4x2400 w/ 90"',
  });
});

test('each actual field overrides the plan only when set', () => {
  assert.deepEqual(effectiveOf(session, plan, { ...actual, distanceM: 12_000, durationS: 3600 }), {
    typeId: 'type-threshold',
    distanceM: 12_000,
    durationS: 3600,
    description: '4x2400 w/ 90"',
  });
});

test('an unplanned session uses its actual values', () => {
  assert.deepEqual(effectiveOf(session, { ...actual, typeId: 'type-easy', distanceM: 8000 }), {
    typeId: 'type-easy',
    distanceM: 8000,
    durationS: null,
    description: null,
  });
});

test('a skipped session keeps its type and description but counts zero distance and time', () => {
  const skipped = { ...session, skipped: true };
  assert.deepEqual(effectiveOf(skipped, plan, { ...actual, distanceM: 5000 }), {
    typeId: 'type-threshold',
    distanceM: 0,
    durationS: 0,
    description: '4x2400 w/ 90"',
  });
  assert.deepEqual(effectiveOf(skipped), { typeId: null, distanceM: 0, durationS: 0, description: null });
});
