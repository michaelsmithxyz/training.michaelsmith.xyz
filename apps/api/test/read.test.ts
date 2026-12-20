import {
  ActionPageSchema,
  EMPTY_STATE,
  SnapshotSchema,
  apply,
  stateFromSnapshot,
  type Action,
  type ActionResult,
  type LoggedAction,
  type Snapshot,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import worker from '../src/index.ts';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Each test calls the Worker as a different athlete, so each gets its own empty, seeded Durable Object.
function request(athlete: string, path: string, init?: RequestInit<IncomingRequestCfProperties>): Promise<Response> {
  return worker.fetch(
    new IncomingRequest(`http://localhost${path}`, init),
    { ...env, DEV_ATHLETE_ID: athlete },
    createExecutionContext(),
  );
}

async function post(athlete: string, actions: readonly Action[]): Promise<ActionResult[]> {
  const response = await request(athlete, '/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actions }),
  });
  expect(response.status).toBe(200);
  return (await response.json<{ results: ActionResult[] }>()).results;
}

async function snapshot(athlete: string, from: string, to: string): Promise<Snapshot> {
  const response = await request(athlete, `/api/snapshot?from=${from}&to=${to}`);
  expect(response.status).toBe(200);
  return SnapshotSchema.parse(await response.json());
}

/** Follows `hasMore` from `since`, requesting pages of `limit` actions, and returns every action pulled. */
async function pullAll(athlete: string, since: number, limit: number): Promise<LoggedAction[]> {
  const response = await request(athlete, `/api/actions?since=${since}&limit=${limit}`);
  expect(response.status).toBe(200);
  const page = ActionPageSchema.parse(await response.json());
  expect(page.actions.length).toBeLessThanOrEqual(limit);
  const last = page.actions.at(-1);
  if (!page.hasMore || !last) {
    return page.actions;
  }
  return [...page.actions, ...(await pullAll(athlete, last.seq, limit))];
}

async function expectBadRequests(path: string, queries: readonly string[]): Promise<void> {
  const statuses = await Promise.all(
    queries.map(async (query) => [query, (await request('bad-requests', `${path}${query}`)).status] as const),
  );
  expect(Object.fromEntries(statuses)).toEqual(Object.fromEntries(queries.map((query) => [query, 400])));
}

let nextId = 0;
function envelope() {
  nextId += 1;
  return { id: `a${nextId}`, version: 1, createdAt: '2026-12-19T12:00:00Z' } as const;
}

function run(id: string, date: string, position = 0, miles = 6): Action {
  return {
    ...envelope(),
    name: 'createSession',
    args: { id, date, position, planned: { typeId: 'easy', distanceM: miles * 1609.344 } },
  };
}

function note(scope: 'day' | 'week', date: string, body: string): Action {
  return { ...envelope(), name: 'setNote', args: { scope, date, body } };
}

/** Keeps what a snapshot of `from`..`to` holds; `weekStart` is the Monday of the week containing `from`. */
function inRange(state: TrainingState, from: string, weekStart: string, to: string): TrainingState {
  const within = (date: string, start: string) => date >= start && date <= to;
  const sessions = new Map([...state.sessions].filter(([, session]) => within(session.date, from)));
  return {
    workoutTypes: state.workoutTypes,
    sessions,
    details: new Map([...state.details].filter(([, detail]) => sessions.has(detail.sessionId))),
    notes: new Map([...state.notes].filter(([, { scope, date }]) => within(date, scope === 'week' ? weekStart : from))),
  };
}

describe('GET /snapshot', () => {
  it('returns rows dated within the inclusive range, week notes for every overlapping week, and all types', async () => {
    const athlete = 'range';
    await post(athlete, [
      run('before', '2026-12-08'),
      run('first', '2026-12-09'),
      run('middle', '2026-12-13', 0),
      {
        ...envelope(),
        name: 'createSession',
        args: { id: 'middle-pt', date: '2026-12-13', position: 1, sport: 'strength' },
      },
      run('last', '2026-12-20'),
      run('after', '2026-12-21'),
      { ...envelope(), name: 'patchDetail', args: { sessionId: 'last', kind: 'actual', fields: { distanceM: 0 } } },
      { ...envelope(), name: 'patchDetail', args: { sessionId: 'after', kind: 'actual', fields: { distanceM: 0 } } },
      note('day', '2026-12-08', 'Travel'),
      note('day', '2026-12-09', 'Weather'),
      note('day', '2026-12-20', 'Race'),
      note('day', '2026-12-21', 'Rest'),
      note('week', '2026-11-30', 'Week before'),
      note('week', '2026-12-07', 'Week containing from'),
      note('week', '2026-12-14', 'Week inside'),
      note('week', '2026-12-21', 'Week after to'),
      { ...envelope(), name: 'upsertWorkoutType', args: { id: 'tempo', name: 'TEMPO', sortOrder: 11 } },
      { ...envelope(), name: 'upsertWorkoutType', args: { id: 'tempo', archivedAt: '2026-12-19T12:00:00Z' } },
    ]);

    const result = await snapshot(athlete, '2026-12-09', '2026-12-20');

    expect(result.sessions.map((session) => session.id)).toEqual(['first', 'middle', 'middle-pt', 'last']);
    expect(result.details.map((detail) => `${detail.sessionId}/${detail.kind}`).toSorted()).toEqual([
      'first/planned',
      'last/actual',
      'last/planned',
      'middle/planned',
    ]);
    expect(result.notes.map((n) => `${n.scope} ${n.date} ${n.body}`).toSorted()).toEqual([
      'day 2026-12-09 Weather',
      'day 2026-12-20 Race',
      'week 2026-12-07 Week containing from',
      'week 2026-12-14 Week inside',
    ]);
    expect(result.workoutTypes.find((type) => type.id === 'easy')?.hidden).toBe(true);
    expect(result.workoutTypes.find((type) => type.id === 'tempo')?.archivedAt).toBe('2026-12-19T12:00:00Z');
    expect(result.workoutTypes).toHaveLength(12);

    const singleDay = await snapshot(athlete, '2026-12-21', '2026-12-21');
    expect(singleDay.sessions.map((session) => session.id)).toEqual(['after']);
    expect(singleDay.notes.map((n) => n.body).toSorted()).toEqual(['Rest', 'Week after to']);
  });

  it('reports the seq of the last applied action alongside the rows it includes', async () => {
    const athlete = 'seq';
    const empty = await snapshot(athlete, '2026-12-14', '2026-12-20');
    expect(empty).toMatchObject({ seq: 0, sessions: [], details: [], notes: [] });
    expect(empty.workoutTypes).toHaveLength(11);

    const batch = [run('s1', '2026-12-14'), run('s2', '2026-12-15'), note('day', '2026-12-16', 'Travel')];
    const results = await post(athlete, batch);
    await post(athlete, batch);
    const rejected = await post(athlete, [
      { ...envelope(), name: 'patchSession', args: { id: 'missing', notes: 'x' } },
    ]);
    expect(rejected[0]?.status).toBe('rejected');

    const current = await snapshot(athlete, '2026-12-14', '2026-12-20');
    expect(results.map((result) => result.status)).toEqual(['applied', 'applied', 'applied']);
    expect(current.seq).toBe(3);
    expect(current.sessions.map((session) => session.id)).toEqual(['s1', 's2']);
    expect(await pullAll(athlete, current.seq, 10)).toEqual([]);
  });

  it('rejects missing, malformed, and reversed dates', async () => {
    await expectBadRequests('/api/snapshot', [
      '',
      '?from=2026-12-14',
      '?to=2026-12-20',
      '?from=2026-12-14&to=12/20/2026',
      '?from=2026-02-30&to=2026-03-01',
      '?from=2026-12-21&to=2026-12-20',
    ]);
    const wrongMethod = await request('bad-requests', '/api/snapshot?from=2026-12-14&to=2026-12-20', {
      method: 'POST',
    });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('Allow')).toBe('GET');
  });
});

describe('GET /actions', () => {
  it('pages through logged actions in seq order with their original envelopes', async () => {
    const athlete = 'paging';
    const script = [
      run('p1', '2026-12-14'),
      run('p2', '2026-12-15'),
      { ...envelope(), name: 'moveSession', args: { id: 'p2', target: { after: 'p1' } } },
      note('week', '2026-12-14', 'Base'),
      { ...envelope(), name: 'deleteSession', args: { id: 'p1' } },
    ] satisfies Action[];
    await post(athlete, script);

    const expected = script.map((action, index) => ({ seq: index + 1, action }));
    expect(await pullAll(athlete, 0, 2)).toEqual(expected);
    expect(await pullAll(athlete, 3, 1)).toEqual(expected.slice(3));

    const defaultPage = ActionPageSchema.parse(await (await request(athlete, '/api/actions?since=0')).json());
    expect(defaultPage).toEqual({ actions: expected, hasMore: false });
    const exactPage = ActionPageSchema.parse(await (await request(athlete, '/api/actions?since=0&limit=5')).json());
    expect(exactPage.hasMore).toBe(false);
  });

  it('replays pulled actions through apply to the same state as the snapshot', async () => {
    const athlete = 'replay';
    const seeded = stateFromSnapshot(await snapshot(athlete, '2026-12-14', '2026-12-14'));
    expect(seeded.workoutTypes.size).toBe(11);
    expect(seeded.sessions).toEqual(EMPTY_STATE.sessions);

    await post(athlete, [
      { ...envelope(), name: 'upsertWorkoutType', args: { id: 'tempo', name: 'TEMPO', sortOrder: 11 } },
      { ...envelope(), name: 'upsertWorkoutType', args: { id: 'threshold', color: '#c0392b' } },
      run('r1', '2026-12-16', 0),
      run('r2', '2026-12-16', 1),
      run('r3', '2026-12-22', 0),
      run('r4', '2026-12-13', 0),
      {
        ...envelope(),
        name: 'patchDetail',
        args: { sessionId: 'r1', kind: 'actual', fields: { typeId: 'tempo', distanceM: 12000 } },
      },
      { ...envelope(), name: 'patchSession', args: { id: 'r2', skipped: true, notes: 'Sick' } },
      { ...envelope(), name: 'moveSession', args: { id: 'r3', target: { after: 'r1' } } },
      { ...envelope(), name: 'moveSession', args: { id: 'r2', target: { firstOn: '2026-12-23' } } },
      { ...envelope(), name: 'createSession', args: { id: 'r5', date: '2026-12-19', position: 0, sport: 'strength' } },
      { ...envelope(), name: 'deleteSession', args: { id: 'r5' } },
      note('week', '2026-12-07', 'Week containing from'),
      note('week', '2026-12-14', 'Peak'),
      note('week', '2026-12-21', 'Taper'),
      note('day', '2026-12-17', 'Travel'),
      note('day', '2026-12-17', 'Travel to Seattle'),
      note('day', '2026-12-12', 'Weather'),
    ]);

    const from = '2026-12-09';
    const to = '2026-12-19';
    const current = await snapshot(athlete, from, to);
    const pulled = await pullAll(athlete, 0, 3);
    expect(pulled.at(-1)?.seq).toBe(current.seq);

    const replayed = pulled.reduce((state, { action }) => apply(state, action).state, seeded);
    expect(stateFromSnapshot(current)).toEqual(inRange(replayed, from, '2026-12-07', to));
    expect(current.sessions.map((session) => session.id)).toEqual(['r4', 'r1', 'r3']);
  });

  it('rejects a missing or malformed cursor and limit', async () => {
    await expectBadRequests('/api/actions', [
      '',
      '?since=',
      '?since=-1',
      '?since=abc',
      '?since=1.5',
      '?since=0&limit=0',
      '?since=0&limit=x',
    ]);
  });
});
