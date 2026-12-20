import {
  EMPTY_STATE,
  detailKey,
  effectiveSession,
  type EffectiveSession,
  type Session,
  type SessionDetail,
  type TrainingState,
} from '@michaelsmithxyz/training-model';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import {
  detailFromRow,
  sessionFromRow,
  workoutTypeFromRow,
  writeChange,
  type SessionDetailRow,
  type SessionRow,
  type WorkoutTypeRow,
} from '../src/rows.ts';
import { SCHEMA_VERSION, migrate } from '../src/schema.ts';

function logStub(name: string) {
  return env.TRAINING_LOG.get(env.TRAINING_LOG.idFromName(name));
}

function readWorkoutTypes(sql: SqlStorage) {
  return sql
    .exec<WorkoutTypeRow>('SELECT * FROM workout_type ORDER BY sort_order')
    .toArray()
    .map((row) => workoutTypeFromRow(row));
}

function readMigrations(sql: SqlStorage) {
  return sql.exec<{ version: number }>('SELECT version FROM schema_migration ORDER BY version').toArray();
}

describe('schema', () => {
  it('creates the tables, the effective view, and the seeded workout types on first start', async () => {
    await runInDurableObject(logStub('fresh'), (_instance, state) => {
      const { sql } = state.storage;
      const objects = sql
        .exec<{ type: string; name: string }>(
          "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
        )
        .toArray();
      expect(objects).toEqual([
        { type: 'table', name: 'action_log' },
        { type: 'table', name: 'note' },
        { type: 'table', name: 'schema_migration' },
        { type: 'table', name: 'session' },
        { type: 'index', name: 'session_by_date' },
        { type: 'table', name: 'session_detail' },
        { type: 'view', name: 'session_effective' },
        { type: 'table', name: 'workout_type' },
      ]);
      expect(readMigrations(sql)).toEqual([{ version: SCHEMA_VERSION }]);
      expect(readWorkoutTypes(sql).map(({ id, name, hidden, sortOrder }) => ({ id, name, hidden, sortOrder }))).toEqual(
        [
          { id: 'easy', name: 'EASY', hidden: true, sortOrder: 0 },
          { id: 'threshold', name: 'THRESHOLD', hidden: false, sortOrder: 1 },
          { id: 'long', name: 'LONG', hidden: false, sortOrder: 2 },
          { id: 'speed', name: 'SPEED', hidden: false, sortOrder: 3 },
          { id: 'specific', name: 'SPECIFIC', hidden: false, sortOrder: 4 },
          { id: 'specific-speed', name: 'SPECIFIC SPEED', hidden: false, sortOrder: 5 },
          { id: 'supportive-speed', name: 'SUPPORTIVE SPEED', hidden: false, sortOrder: 6 },
          { id: 'specific-endurance', name: 'SPECIFIC ENDURANCE', hidden: false, sortOrder: 7 },
          { id: 'supportive-endurance', name: 'SUPPORTIVE ENDURANCE', hidden: false, sortOrder: 8 },
          { id: 'base', name: 'BASE', hidden: false, sortOrder: 9 },
          { id: 'race', name: 'RACE', hidden: false, sortOrder: 10 },
        ],
      );
    });
  });

  it('leaves an up-to-date database unchanged when migrations run again', async () => {
    const stub = logStub('restarted');
    const session: Session = { id: 's1', date: '2026-12-14', position: 0, sport: 'run', skipped: false, notes: '' };
    const before = await runInDurableObject(stub, (_instance, state) => {
      writeChange(state.storage.sql, { table: 'session', before: null, after: session });
      migrate(state.storage);
      return { migrations: readMigrations(state.storage.sql), types: readWorkoutTypes(state.storage.sql) };
    });

    await evictDurableObject(stub);
    await runInDurableObject(stub, (_instance, state) => {
      const { sql } = state.storage;
      expect(readMigrations(sql)).toEqual(before.migrations);
      expect(readWorkoutTypes(sql)).toEqual(before.types);
      expect(
        sql
          .exec<SessionRow>('SELECT * FROM session')
          .toArray()
          .map((row) => sessionFromRow(row)),
      ).toEqual([session]);
    });
  });
});

const sessions: Session[] = [
  { id: 'planned-only', date: '2026-12-14', position: 0, sport: 'run', skipped: false, notes: '' },
  { id: 'overridden', date: '2026-12-15', position: 0, sport: 'run', skipped: false, notes: 'Cut short, calf' },
  { id: 'unplanned', date: '2026-12-15', position: 1, sport: 'run', skipped: false, notes: '' },
  { id: 'skipped', date: '2026-12-16', position: 0, sport: 'run', skipped: true, notes: 'Sick' },
  { id: 'timed', date: '2026-12-17', position: 0, sport: 'run', skipped: false, notes: '' },
  { id: 'no-details', date: '2026-12-17', position: 1, sport: 'strength', skipped: false, notes: '3x10 calf raises' },
];

function detail(fields: Pick<SessionDetail, 'sessionId' | 'kind'> & Partial<SessionDetail>): SessionDetail {
  return {
    typeId: null,
    distanceM: null,
    durationS: null,
    description: null,
    source: 'manual',
    externalId: null,
    ...fields,
  };
}

const details: SessionDetail[] = [
  detail({
    sessionId: 'planned-only',
    kind: 'planned',
    typeId: 'threshold',
    distanceM: 16_093.44,
    description: '4x2400 threshold w/ 90″',
  }),
  detail({ sessionId: 'overridden', kind: 'planned', typeId: 'long', distanceM: 19_312.128, description: 'Long run' }),
  detail({ sessionId: 'overridden', kind: 'actual', distanceM: 12_874.752 }),
  detail({
    sessionId: 'unplanned',
    kind: 'actual',
    typeId: 'easy',
    distanceM: 6_437.376,
    source: 'strava',
    externalId: '123',
  }),
  detail({ sessionId: 'skipped', kind: 'planned', typeId: 'speed', distanceM: 9_656.064, description: '16x400' }),
  detail({ sessionId: 'skipped', kind: 'actual', typeId: 'easy', distanceM: 3_218.688 }),
  detail({ sessionId: 'timed', kind: 'planned', typeId: 'easy', durationS: 1_500, description: "25' jog" }),
];

describe('session_effective', () => {
  it("matches the model's effective values for planned, overridden, unplanned, skipped, and timed sessions", async () => {
    await runInDurableObject(logStub('fixtures'), (_instance, state) => {
      const { sql } = state.storage;
      for (const session of sessions) {
        writeChange(sql, { table: 'session', before: null, after: session });
      }
      for (const row of details) {
        writeChange(sql, { table: 'session_detail', before: null, after: row });
      }

      const loaded: TrainingState = {
        ...EMPTY_STATE,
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
              const mapped = detailFromRow(row);
              return [detailKey(mapped.sessionId, mapped.kind), mapped];
            }),
        ),
      };
      expect([...loaded.sessions.values()]).toEqual(expect.arrayContaining(sessions));
      expect([...loaded.details.values()]).toEqual(expect.arrayContaining(details));

      const fromView: EffectiveSession[] = sql
        .exec<SessionRow & EffectiveColumns>('SELECT * FROM session_effective ORDER BY date, position')
        .toArray()
        .map((row) =>
          Object.assign(sessionFromRow(row), {
            typeId: row.type_id,
            distanceM: row.distance_m,
            durationS: row.duration_s,
            description: row.description,
          }),
        );
      expect(fromView).toEqual(sessions.map((session) => effectiveSession(loaded, session)));
    });
  });

  it('rejects details that reference a missing workout type and cascades session deletes to details', async () => {
    await runInDurableObject(logStub('foreign-keys'), (_instance, state) => {
      const { sql } = state.storage;
      const session: Session = { id: 's1', date: '2026-12-14', position: 0, sport: 'run', skipped: false, notes: '' };
      const planned = detail({ sessionId: 's1', kind: 'planned', typeId: 'threshold' });
      writeChange(sql, { table: 'session', before: null, after: session });
      writeChange(sql, { table: 'session_detail', before: null, after: planned });

      expect(() =>
        writeChange(sql, {
          table: 'session_detail',
          before: null,
          after: { ...planned, kind: 'actual', typeId: 'nope' },
        }),
      ).toThrow(/FOREIGN KEY/u);
      const threshold = readWorkoutTypes(sql).find((type) => type.id === 'threshold') ?? null;
      expect(() => writeChange(sql, { table: 'workout_type', before: threshold, after: null })).toThrow(/FOREIGN KEY/u);

      writeChange(sql, { table: 'session', before: session, after: null });
      expect(sql.exec('SELECT * FROM session_detail').toArray()).toEqual([]);
    });
  });
});

type EffectiveColumns = {
  type_id: string | null;
  distance_m: number | null;
  duration_s: number | null;
  description: string | null;
};
