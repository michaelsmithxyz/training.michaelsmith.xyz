import {
  DETAIL_KINDS,
  NOTE_SCOPES,
  SPORTS,
  type Change,
  type Note,
  type Session,
  type SessionDetail,
  type WorkoutType,
} from '@michaelsmithxyz/training-model';

export type WorkoutTypeRow = {
  id: string;
  name: string;
  color: string | null;
  hidden: number;
  sort_order: number;
  archived_at: string | null;
};

export type SessionRow = {
  id: string;
  date: string;
  position: number;
  sport: string;
  skipped: number;
  notes: string;
};

export type SessionDetailRow = {
  session_id: string;
  kind: string;
  type_id: string | null;
  distance_m: number | null;
  duration_s: number | null;
  description: string | null;
  source: string;
  external_id: string | null;
};

export type NoteRow = {
  scope: string;
  date: string;
  body: string;
};

export function workoutTypeFromRow(row: WorkoutTypeRow): WorkoutType {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    hidden: row.hidden === 1,
    sortOrder: row.sort_order,
    archivedAt: row.archived_at,
  };
}

export function sessionFromRow(row: SessionRow): Session {
  return {
    id: row.id,
    date: row.date,
    position: row.position,
    sport: oneOf(SPORTS, row.sport, 'session.sport'),
    skipped: row.skipped === 1,
    notes: row.notes,
  };
}

export function detailFromRow(row: SessionDetailRow): SessionDetail {
  return {
    sessionId: row.session_id,
    kind: oneOf(DETAIL_KINDS, row.kind, 'session_detail.kind'),
    typeId: row.type_id,
    distanceM: row.distance_m,
    durationS: row.duration_s,
    description: row.description,
    source: row.source,
    externalId: row.external_id,
  };
}

export function noteFromRow(row: NoteRow): Note {
  return { scope: oneOf(NOTE_SCOPES, row.scope, 'note.scope'), date: row.date, body: row.body };
}

/**
 * Writes one row change from the model's `diff` to SQL: deletes by the old row's key, otherwise
 * inserts or updates the new row in place. Updates never delete the existing row, so a session's
 * details survive an update to the session.
 */
export function writeChange(sql: SqlStorage, change: Change): void {
  switch (change.table) {
    case 'workout_type': {
      const { before, after } = change;
      if (!after) {
        if (before) {
          sql.exec('DELETE FROM workout_type WHERE id = ?', before.id);
        }
        return;
      }
      sql.exec(
        `INSERT INTO workout_type (id, name, color, hidden, sort_order, archived_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, color = excluded.color, hidden = excluded.hidden,
           sort_order = excluded.sort_order, archived_at = excluded.archived_at`,
        after.id,
        after.name,
        after.color,
        after.hidden ? 1 : 0,
        after.sortOrder,
        after.archivedAt,
      );
      return;
    }
    case 'session': {
      const { before, after } = change;
      if (!after) {
        if (before) {
          sql.exec('DELETE FROM session WHERE id = ?', before.id);
        }
        return;
      }
      sql.exec(
        `INSERT INTO session (id, date, position, sport, skipped, notes)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           date = excluded.date, position = excluded.position, sport = excluded.sport,
           skipped = excluded.skipped, notes = excluded.notes`,
        after.id,
        after.date,
        after.position,
        after.sport,
        after.skipped ? 1 : 0,
        after.notes,
      );
      return;
    }
    case 'session_detail': {
      const { before, after } = change;
      if (!after) {
        if (before) {
          sql.exec('DELETE FROM session_detail WHERE session_id = ? AND kind = ?', before.sessionId, before.kind);
        }
        return;
      }
      sql.exec(
        `INSERT INTO session_detail
           (session_id, kind, type_id, distance_m, duration_s, description, source, external_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, kind) DO UPDATE SET
           type_id = excluded.type_id, distance_m = excluded.distance_m,
           duration_s = excluded.duration_s, description = excluded.description,
           source = excluded.source, external_id = excluded.external_id`,
        after.sessionId,
        after.kind,
        after.typeId,
        after.distanceM,
        after.durationS,
        after.description,
        after.source,
        after.externalId,
      );
      return;
    }
    case 'note': {
      const { before, after } = change;
      if (!after) {
        if (before) {
          sql.exec('DELETE FROM note WHERE scope = ? AND date = ?', before.scope, before.date);
        }
        return;
      }
      sql.exec(
        `INSERT INTO note (scope, date, body) VALUES (?, ?, ?)
         ON CONFLICT (scope, date) DO UPDATE SET body = excluded.body`,
        after.scope,
        after.date,
        after.body,
      );
    }
  }
}

function oneOf<const Values extends readonly string[]>(values: Values, value: string, column: string): Values[number] {
  const found = values.find((candidate) => candidate === value);
  if (found === undefined) {
    throw new Error(`Unexpected ${column} value ${JSON.stringify(value)}`);
  }
  return found;
}
