import { buildSheetImport } from '@michaelsmithxyz/training-import';
import spring from '@michaelsmithxyz/training-import/fixtures/2026-weeks-1-13.csv?raw';
import fall from '@michaelsmithxyz/training-import/fixtures/2026-weeks-37-53.csv?raw';
import {
  ActionResultsSchema,
  SnapshotSchema,
  apply,
  effectiveSession,
  metersToMiles,
  milesToMeters,
  stateFromSnapshot,
  type Action,
  type ActionArgs,
  type ActionResult,
  type Snapshot,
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

function importAction(id: string, args: ActionArgs<'importSheet'>): Action {
  return { id, name: 'importSheet', version: 1, createdAt: '2026-12-19T12:00:00Z', args };
}

async function post(athlete: string, action: Action): Promise<ActionResult | undefined> {
  const response = await request(athlete, '/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actions: [action] }),
  });
  expect(response.status).toBe(200);
  return ActionResultsSchema.parse(await response.json()).results[0];
}

async function snapshot(athlete: string, from: string, to: string): Promise<Snapshot> {
  const response = await request(athlete, `/api/snapshot?from=${from}&to=${to}`);
  expect(response.status).toBe(200);
  return SnapshotSchema.parse(await response.json());
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

describe('importSheet', () => {
  it('imports the 2026 fixtures so that each week counts the miles in its Σ row', async () => {
    const sheet = buildSheetImport([
      { file: '2026-weeks-1-13.csv', csv: spring },
      { file: '2026-weeks-37-53.csv', csv: fall },
    ]);
    const action = importAction('import-fixtures', sheet.args);
    const empty = await snapshot('fixtures', '2025-12-29', '2027-01-03');

    expect(await post('fixtures', action)).toEqual({ id: 'import-fixtures', status: 'applied', seq: 1 });

    const after = await snapshot('fixtures', '2025-12-29', '2027-01-03');
    const state = stateFromSnapshot(after);
    expect(state).toEqual(apply(stateFromSnapshot(empty), action).state);
    expect(after.sessions).toHaveLength(sheet.args.sessions.length);
    expect(after.notes).toHaveLength(sheet.args.notes.length);

    const weekMiles = sheet.weeks.map((week) => {
      const end = addDays(week.monday, 6);
      const meters = after.sessions
        .filter((session) => session.sport === 'run' && session.date >= week.monday && session.date <= end)
        .reduce((sum, session) => sum + (effectiveSession(state, session).distanceM ?? 0), 0);
      return { monday: week.monday, miles: Math.round(metersToMiles(meters) * 100) / 100 };
    });
    expect(weekMiles).toEqual(sheet.weeks.map((week) => ({ monday: week.monday, miles: week.totalMiles })));
    expect(sheet.weeks).toHaveLength(30);

    const again = await post('fixtures', importAction('import-again', sheet.args));
    expect(again).toEqual({
      id: 'import-again',
      status: 'rejected',
      reason: 'A sheet can only be imported into a log with no sessions or notes',
    });
  });

  it('imports again after the log is reset, continuing the seq so clients pull the new import', async () => {
    const sheet = buildSheetImport([{ file: '2026-weeks-1-13.csv', csv: spring }]);
    const extraType = { id: 'hill-reps', name: 'HILL REPS', sortOrder: 11 };
    const empty = await snapshot('reset', '2025-12-29', '2026-04-05');
    expect(await post('reset', importAction('import-1', { ...sheet.args, workoutTypes: [extraType] }))).toMatchObject({
      status: 'applied',
      seq: 1,
    });

    const reset = await request('reset', '/api/log', { method: 'DELETE' });
    expect(reset.status).toBe(204);
    expect(await snapshot('reset', '2025-12-29', '2026-04-05')).toEqual(empty);

    const again = importAction('import-2', { ...sheet.args, workoutTypes: [extraType] });
    expect(await post('reset', again)).toEqual({ id: 'import-2', status: 'applied', seq: 2 });
    const after = await snapshot('reset', '2025-12-29', '2026-04-05');
    expect(stateFromSnapshot(after)).toEqual(apply(stateFromSnapshot(empty), again).state);
    expect(after.seq).toBe(2);
  });

  it('applies six years of daily sessions as one action, creating its workout type first', async () => {
    const sessions: ActionArgs<'importSheet'>['sessions'] = [];
    const notes: ActionArgs<'importSheet'>['notes'] = [];
    for (let day = 0; day < 6 * 364; day += 1) {
      const date = addDays('2022-01-03', day);
      sessions.push({
        id: `0000${String(day).padStart(4, '0')}-0000-7000-8000-000000000000`,
        date,
        position: 0,
        planned: {
          typeId: day % 7 === 1 ? 'hill-reps' : 'easy',
          distanceM: milesToMeters(6),
          description: day % 7 === 1 ? '10x90" hill w/ jog down' : 'Easy',
          source: 'sheet',
        },
      });
      if (day % 7 === 0) {
        notes.push({ scope: 'week', date, body: `Week starting ${date}` });
      }
    }
    const args = { workoutTypes: [{ id: 'hill-reps', name: 'HILL REPS', sortOrder: 11 }], sessions, notes };

    expect(await post('large', importAction('import-large', args))).toMatchObject({ status: 'applied' });

    const after = await snapshot('large', '2022-01-03', '2027-12-31');
    expect(after.sessions).toHaveLength(sessions.length);
    expect(after.details).toHaveLength(sessions.length);
    expect(after.notes).toHaveLength(notes.length);
    expect(after.workoutTypes.map((type) => type.id)).toContain('hill-reps');
  });

  it('rejects an import whose sessions use a workout type that does not exist, writing nothing', async () => {
    const args = {
      workoutTypes: [],
      sessions: [{ id: 'session-1', date: '2026-03-03', position: 0, planned: { typeId: 'tempo' } }],
      notes: [{ scope: 'day' as const, date: '2026-03-04', body: 'Travel' }],
    };

    const result = await post('unknown-type', importAction('import-unknown', args));
    expect(result?.status === 'rejected' && result.reason).toContain('FOREIGN KEY constraint failed');
    const after = await snapshot('unknown-type', '2026-03-01', '2026-03-31');
    expect({ sessions: after.sessions, notes: after.notes, seq: after.seq }).toEqual({
      sessions: [],
      notes: [],
      seq: 0,
    });
  });
});
