import {
  ActionSchema,
  ApplyError,
  apply,
  detailKey,
  diff,
  noteKey,
  type Action,
  type ActionPage,
  type ActionResult,
  type Note,
  type Session,
  type SessionDetail,
  type Snapshot,
  type TrainingState,
  type WorkoutType,
} from '@michaelsmithxyz/training-model';
import { DurableObject } from 'cloudflare:workers';

import {
  detailFromRow,
  noteFromRow,
  sessionFromRow,
  workoutTypeFromRow,
  writeChange,
  type NoteRow,
  type SessionDetailRow,
  type SessionRow,
  type WorkoutTypeRow,
} from './rows.ts';
import { migrate } from './schema.ts';

/** One athlete's training log, stored in the Durable Object's SQLite database. */
export class TrainingLog extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(() => {
      migrate(ctx.storage);
      return Promise.resolve();
    });
  }

  /** Runs a trivial query against the object's SQLite storage and reports the database size in bytes. */
  health(): { databaseBytes: number } {
    this.ctx.storage.sql.exec('SELECT 1').one();
    return { databaseBytes: this.ctx.storage.sql.databaseSize };
  }

  /**
   * Deletes every session, note, logged action, and added workout type, leaving the log as a new one
   * starting with the default workout types. Later actions still get higher seqs than any action logged
   * before the reset, so clients that pull from an older seq receive them.
   */
  async reset(): Promise<void> {
    const { storage } = this.ctx;
    const lastSeq = storage.sql
      .exec<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'action_log'")
      .toArray()[0]?.seq;
    await storage.deleteAll();
    migrate(storage);
    if (lastSeq !== undefined) {
      storage.sql.exec("INSERT INTO sqlite_sequence (name, seq) VALUES ('action_log', ?)", lastSeq);
    }
  }

  /**
   * Applies validated actions in order, each in its own transaction, and returns one result per
   * action handled. Stops at the first rejected action: earlier actions stay applied, and the
   * results end with the rejection, so actions after it are neither applied nor reported.
   */
  applyActions(actions: readonly Action[]): ActionResult[] {
    const results: ActionResult[] = [];
    for (const action of actions) {
      const result = applyAction(this.ctx.storage, action);
      results.push(result);
      if (result.status === 'rejected') {
        break;
      }
    }
    return results;
  }

  /**
   * Reads the sessions, details, and day notes dated `from` through `to` (YYYY-MM-DD, inclusive),
   * the week notes for every week overlapping that range, all workout types, and the last logged
   * action's seq (0 when the log is empty).
   */
  snapshot(from: string, to: string): Snapshot {
    const { sql } = this.ctx.storage;
    return {
      seq: sql.exec<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM action_log').one().seq,
      workoutTypes: this.workoutTypes(),
      sessions: selectSessions(sql, 'date BETWEEN ? AND ? ORDER BY date, position, id', from, to),
      details: selectDetails(sql, 'session_id IN (SELECT id FROM session WHERE date BETWEEN ? AND ?)', from, to),
      notes: selectNotes(
        sql,
        "(scope = 'day' AND date BETWEEN ? AND ?) OR (scope = 'week' AND date BETWEEN ? AND ?) ORDER BY date, scope",
        from,
        to,
        weekStart(from),
        to,
      ),
    };
  }

  /** Returns every workout type, including archived ones, in display order. */
  workoutTypes(): WorkoutType[] {
    return selectWorkoutTypes(this.ctx.storage.sql, 'TRUE ORDER BY sort_order, id');
  }

  /** Returns up to `limit` logged actions with a seq greater than `since`, in seq order. */
  actionsSince(since: number, limit: number): ActionPage {
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; id: string; name: string; version: number; args_json: string; created_at: string }>(
        'SELECT seq, id, name, version, args_json, created_at FROM action_log WHERE seq > ? ORDER BY seq LIMIT ?',
        since,
        limit + 1,
      )
      .toArray();
    return {
      actions: rows.slice(0, limit).map((row) => {
        const args: unknown = JSON.parse(row.args_json);
        const action = ActionSchema.parse({
          id: row.id,
          name: row.name,
          version: row.version,
          createdAt: row.created_at,
          args,
        });
        return { seq: row.seq, action };
      }),
      hasMore: rows.length > limit,
    };
  }
}

/** Returns the Monday that starts the week containing `date`, both as YYYY-MM-DD. */
function weekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function applyAction(storage: DurableObjectStorage, action: Action): ActionResult {
  const { sql } = storage;
  const { id } = action;
  try {
    return storage.transactionSync((): ActionResult => {
      const logged = sql.exec<{ seq: number }>('SELECT seq FROM action_log WHERE id = ?', id).toArray()[0];
      if (logged) {
        return { id, status: 'duplicate', seq: logged.seq };
      }

      const before = loadAffectedRows(sql, action);
      const { state, inverse } = apply(before, action);
      for (const change of diff(before, state)) {
        writeChange(sql, change);
      }
      const { seq } = sql
        .exec<{ seq: number }>(
          `INSERT INTO action_log (id, name, version, args_json, inverse_json, created_at, applied_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           RETURNING seq`,
          id,
          action.name,
          action.version,
          JSON.stringify(action.args),
          inverse === null ? null : JSON.stringify(inverse),
          action.createdAt,
          new Date().toISOString(),
        )
        .one();
      return { id, status: 'applied', seq };
    });
  } catch (error) {
    if (error instanceof ApplyError || isConstraintError(error)) {
      return { id, status: 'rejected', reason: error.message };
    }
    throw error;
  }
}

/** Matches SQLite constraint failures, such as a detail whose workout type doesn't exist. */
function isConstraintError(error: unknown): error is Error {
  return error instanceof Error && error.message.includes('SQLITE_CONSTRAINT');
}

/**
 * Reads every row `action` can read or change into a partial state. `apply` gives the same result on
 * this state as on the full one, and `diff` only compares these rows.
 */
function loadAffectedRows(sql: SqlStorage, action: Action): TrainingState {
  switch (action.name) {
    case 'createSession':
    case 'patchSession':
      return partialState({ sessions: selectSessions(sql, 'id = ?', action.args.id) });
    case 'patchDetail': {
      const { sessionId, kind } = action.args;
      return partialState({
        sessions: selectSessions(sql, 'id = ?', sessionId),
        details: selectDetails(sql, 'session_id = ? AND kind = ?', sessionId, kind),
      });
    }
    case 'deleteDetail': {
      const { sessionId, kind } = action.args;
      return partialState({ details: selectDetails(sql, 'session_id = ? AND kind = ?', sessionId, kind) });
    }
    case 'deleteSession':
      return partialState({
        sessions: selectSessions(sql, 'id = ?', action.args.id),
        details: selectDetails(sql, 'session_id = ?', action.args.id),
      });
    case 'moveSession': {
      // Renumbering needs every session on the source day and the target day.
      const { id, target } = action.args;
      const anchor = 'after' in target ? target.after : null;
      const firstOn = 'firstOn' in target ? target.firstOn : null;
      return partialState({
        sessions: selectSessions(
          sql,
          'date IN (SELECT date FROM session WHERE id IN (?, ?)) OR date = ?',
          id,
          anchor,
          firstOn,
        ),
      });
    }
    case 'setNote': {
      const { scope, date } = action.args;
      return partialState({ notes: selectNotes(sql, 'scope = ? AND date = ?', scope, date) });
    }
    case 'upsertWorkoutType':
      // Names are unique across all workout types.
      return partialState({ workoutTypes: selectWorkoutTypes(sql, 'TRUE') });
    case 'deleteWorkoutType':
      // The foreign key from session_detail rejects deleting a type that any detail uses.
      return partialState({ workoutTypes: selectWorkoutTypes(sql, 'id = ?', action.args.id) });
    case 'importSheet':
      // The import needs every workout type to check ids and names, and any one session or note to
      // reject a log that already has history; every session it creates is new.
      return partialState({
        workoutTypes: selectWorkoutTypes(sql, 'TRUE'),
        sessions: selectSessions(sql, 'TRUE LIMIT 1'),
        notes: selectNotes(sql, 'TRUE LIMIT 1'),
      });
  }
}

function partialState(rows: {
  workoutTypes?: WorkoutType[];
  sessions?: Session[];
  details?: SessionDetail[];
  notes?: Note[];
}): TrainingState {
  return {
    workoutTypes: new Map(rows.workoutTypes?.map((type) => [type.id, type])),
    sessions: new Map(rows.sessions?.map((session) => [session.id, session])),
    details: new Map(rows.details?.map((detail) => [detailKey(detail.sessionId, detail.kind), detail])),
    notes: new Map(rows.notes?.map((note) => [noteKey(note.scope, note.date), note])),
  };
}

function selectWorkoutTypes(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): WorkoutType[] {
  return sql
    .exec<WorkoutTypeRow>(`SELECT * FROM workout_type WHERE ${where}`, ...bindings)
    .toArray()
    .map((row) => workoutTypeFromRow(row));
}

function selectSessions(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): Session[] {
  return sql
    .exec<SessionRow>(`SELECT * FROM session WHERE ${where}`, ...bindings)
    .toArray()
    .map((row) => sessionFromRow(row));
}

function selectDetails(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): SessionDetail[] {
  return sql
    .exec<SessionDetailRow>(`SELECT * FROM session_detail WHERE ${where}`, ...bindings)
    .toArray()
    .map((row) => detailFromRow(row));
}

function selectNotes(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): Note[] {
  return sql
    .exec<NoteRow>(`SELECT * FROM note WHERE ${where}`, ...bindings)
    .toArray()
    .map((row) => noteFromRow(row));
}
