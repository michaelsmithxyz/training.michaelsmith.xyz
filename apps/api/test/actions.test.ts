import {
  apply,
  detailKey,
  noteKey,
  type Action,
  type ActionBody,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import {
  detailFromRow,
  noteFromRow,
  sessionFromRow,
  workoutTypeFromRow,
  type NoteRow,
  type SessionDetailRow,
  type SessionRow,
  type WorkoutTypeRow,
} from '../src/rows.ts';
import type { ActionResult } from '../src/training-log.ts';

const log = () => env.TRAINING_LOG.get(env.TRAINING_LOG.idFromName(env.DEV_ATHLETE_ID));

function envelope(id: string) {
  return { id, version: 1, createdAt: '2026-12-19T12:00:00Z' } as const;
}

function postActions(body: unknown): Promise<Response> {
  return exports.default.fetch('http://localhost/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function applyThroughApi(actions: readonly Action[]): Promise<ActionResult[]> {
  const response = await postActions({ actions });
  expect(response.status).toBe(200);
  return (await response.json<{ results: ActionResult[] }>()).results;
}

function readState(): Promise<TrainingState> {
  return runInDurableObject(log(), (_instance, { storage: { sql } }) => ({
    workoutTypes: new Map(
      sql
        .exec<WorkoutTypeRow>('SELECT * FROM workout_type')
        .toArray()
        .map((row) => [row.id, workoutTypeFromRow(row)]),
    ),
    sessions: new Map(
      sql
        .exec<SessionRow>('SELECT * FROM session')
        .toArray()
        .map((row) => [row.id, sessionFromRow(row)]),
    ),
    details: new Map(
      sql
        .exec<SessionDetailRow>('SELECT * FROM session_detail')
        .toArray()
        .map((row) => {
          const detail = detailFromRow(row);
          return [detailKey(detail.sessionId, detail.kind), detail];
        }),
    ),
    notes: new Map(
      sql
        .exec<NoteRow>('SELECT * FROM note')
        .toArray()
        .map((row) => {
          const note = noteFromRow(row);
          return [noteKey(note.scope, note.date), note];
        }),
    ),
  }));
}

function seqs(results: readonly ActionResult[]): (number | null)[] {
  return results.map((result) => ('seq' in result ? result.seq : null));
}

interface LoggedAction {
  seq: number;
  id: string;
  name: string;
  version: number;
  args: unknown;
  inverse: unknown;
  createdAt: string;
}

function readLog(ids: readonly string[]): Promise<LoggedAction[]> {
  return runInDurableObject(log(), (_instance, { storage: { sql } }) =>
    sql
      .exec<{
        seq: number;
        id: string;
        name: string;
        version: number;
        args_json: string;
        inverse_json: string | null;
        created_at: string;
      }>(
        `SELECT seq, id, name, version, args_json, inverse_json, created_at FROM action_log
         WHERE id IN (SELECT value FROM json_each(?)) ORDER BY seq`,
        JSON.stringify(ids),
      )
      .toArray()
      .map((row): LoggedAction => ({
        seq: row.seq,
        id: row.id,
        name: row.name,
        version: row.version,
        args: JSON.parse(row.args_json),
        inverse: row.inverse_json === null ? null : JSON.parse(row.inverse_json),
        createdAt: row.created_at,
      })),
  );
}

describe('POST /actions', () => {
  it('applies every action type to the tables exactly as the in-memory reducer does', async () => {
    const script: Action[] = [
      { ...envelope('p01'), name: 'upsertWorkoutType', args: { id: 'tempo', name: 'TEMPO', sortOrder: 11 } },
      { ...envelope('p02'), name: 'upsertWorkoutType', args: { id: 'threshold', color: '#c0392b' } },
      {
        ...envelope('p03'),
        name: 'createSession',
        args: {
          id: 'p-s1',
          date: '2026-12-14',
          position: 0,
          planned: { typeId: 'threshold', distanceM: 16093.44, description: '4x2400 w/ 90"' },
        },
      },
      {
        ...envelope('p04'),
        name: 'createSession',
        args: { id: 'p-s2', date: '2026-12-14', position: 1, sport: 'strength', notes: 'PT' },
      },
      {
        ...envelope('p05'),
        name: 'createSession',
        args: { id: 'p-s3', date: '2026-12-15', position: 0, planned: { typeId: 'easy', distanceM: 9656.06 } },
      },
      {
        ...envelope('p06'),
        name: 'createSession',
        args: { id: 'p-s4', date: '2026-12-15', position: 1, planned: { typeId: 'tempo', durationS: 1500 } },
      },
      { ...envelope('p07'), name: 'patchSession', args: { id: 'p-s1', notes: '7:58, 7:52, 7:49, 7:45' } },
      {
        ...envelope('p08'),
        name: 'patchDetail',
        args: { sessionId: 'p-s1', kind: 'actual', fields: { distanceM: 17702.78 } },
      },
      {
        ...envelope('p09'),
        name: 'patchDetail',
        args: { sessionId: 'p-s1', kind: 'planned', fields: { description: '5x2400 w/ 90"' } },
      },
      { ...envelope('p10'), name: 'deleteDetail', args: { sessionId: 'p-s1', kind: 'actual' } },
      {
        ...envelope('p11'),
        name: 'patchDetail',
        args: { sessionId: 'p-s3', kind: 'actual', fields: { typeId: 'tempo', description: null } },
      },
      { ...envelope('p12'), name: 'moveSession', args: { id: 'p-s3', target: { after: 'p-s1' } } },
      { ...envelope('p13'), name: 'moveSession', args: { id: 'p-s2', target: { firstOn: '2026-12-16' } } },
      { ...envelope('p14'), name: 'moveSession', args: { id: 'p-s4', target: { firstOn: '2026-12-14' } } },
      { ...envelope('p15'), name: 'setNote', args: { scope: 'week', date: '2026-12-14', body: 'Base week' } },
      { ...envelope('p16'), name: 'setNote', args: { scope: 'day', date: '2026-12-15', body: 'Travel' } },
      { ...envelope('p17'), name: 'setNote', args: { scope: 'day', date: '2026-12-15', body: '' } },
      { ...envelope('p18'), name: 'deleteSession', args: { id: 'p-s2' } },
      { ...envelope('p19'), name: 'patchSession', args: { id: 'p-s3', skipped: true } },
      { ...envelope('p20'), name: 'upsertWorkoutType', args: { id: 'fartlek', name: 'FARTLEK', sortOrder: 12 } },
      { ...envelope('p21'), name: 'deleteWorkoutType', args: { id: 'fartlek' } },
    ];

    const initial = await readState();
    const inverses: ActionBody[] = [];
    let expected = initial;
    for (const action of script) {
      const applied = apply(expected, action);
      expected = applied.state;
      inverses.push(applied.inverse);
    }

    const results = await applyThroughApi(script);

    expect(await readState()).toEqual(expected);
    const logged = await readLog(script.map((action) => action.id));
    const firstSeq = logged[0]?.seq ?? -1;
    expect(results).toEqual(
      script.map((action, index) => ({ id: action.id, status: 'applied', seq: firstSeq + index })),
    );
    expect(logged).toEqual(
      script.map((action, index) => ({
        seq: firstSeq + index,
        id: action.id,
        name: action.name,
        version: action.version,
        args: action.args,
        inverse: inverses[index],
        createdAt: action.createdAt,
      })),
    );
  });

  it('logs and applies each action once when a batch is posted again', async () => {
    const batch: Action[] = [
      { ...envelope('d01'), name: 'createSession', args: { id: 'd-s1', date: '2027-01-04', position: 0 } },
      { ...envelope('d02'), name: 'moveSession', args: { id: 'd-s1', target: { firstOn: '2027-01-05' } } },
    ];

    const first = await applyThroughApi(batch);
    const stateAfterFirst = await readState();
    const second = await applyThroughApi(batch);

    expect(first.map((result) => result.status)).toEqual(['applied', 'applied']);
    expect(second.map((result) => result.status)).toEqual(['duplicate', 'duplicate']);
    expect(seqs(second)).toEqual(seqs(first));
    expect(await readState()).toEqual(stateAfterFirst);
    expect((await readLog(['d01', 'd02'])).map((entry) => entry.id)).toEqual(['d01', 'd02']);
  });

  it('stops at a rejected action, keeps the earlier ones, and leaves nothing of the rejected one', async () => {
    const batch: Action[] = [
      { ...envelope('r01'), name: 'createSession', args: { id: 'r-s1', date: '2027-02-01', position: 0 } },
      {
        ...envelope('r02'),
        name: 'createSession',
        args: { id: 'r-s2', date: '2027-02-01', position: 1, planned: { typeId: 'no-such-type', distanceM: 5000 } },
      },
      { ...envelope('r03'), name: 'setNote', args: { scope: 'day', date: '2027-02-01', body: 'Snow' } },
    ];
    const before = await readState();

    const results = await applyThroughApi(batch);

    const [applied, rejected, ...rest] = results;
    expect(applied).toMatchObject({ id: 'r01', status: 'applied' });
    expect(rejected).toMatchObject({ id: 'r02', status: 'rejected' });
    expect(rejected?.status === 'rejected' ? rejected.reason : '').toContain('FOREIGN KEY constraint failed');
    expect(rest).toEqual([]);
    const after = await readState();
    expect(after.sessions.has('r-s1')).toBe(true);
    expect(after.sessions.has('r-s2')).toBe(false);
    expect(after.details.size).toBe(before.details.size);
    expect(after.notes.has(noteKey('day', '2027-02-01'))).toBe(false);
    expect((await readLog(['r01', 'r02', 'r03'])).map((entry) => entry.id)).toEqual(['r01']);

    const missing = await applyThroughApi([
      { ...envelope('r04'), name: 'patchSession', args: { id: 'no-such-session', notes: 'x' } },
    ]);
    expect(missing).toEqual([{ id: 'r04', status: 'rejected', reason: 'Session no-such-session does not exist' }]);
  });

  it('rejects malformed requests with 400 and other methods with 405', async () => {
    const notJson = await postActions('{"actions": [');
    expect(notJson.status).toBe(400);

    const unknownAction = await postActions({
      actions: [{ ...envelope('m01'), name: 'renameSession', args: { id: 'x' } }],
    });
    expect(unknownAction.status).toBe(400);
    expect((await unknownAction.json<{ error: string }>()).error).toContain('actions[0].name');

    const badArgs = await postActions({
      actions: [{ ...envelope('m02'), name: 'setNote', args: { scope: 'week', date: '2026-12-15', body: 'Tue' } }],
    });
    expect(badArgs.status).toBe(400);
    expect((await badArgs.json<{ error: string }>()).error).toContain('Monday');

    const wrongMethod = await exports.default.fetch('http://localhost/actions', { method: 'PUT' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('Allow')).toBe('GET, POST');
    expect(await readLog(['m01', 'm02'])).toEqual([]);
  });
});
