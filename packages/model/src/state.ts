export const SPORTS = ['run', 'strength', 'cross_train'] as const;
export type Sport = (typeof SPORTS)[number];

export const DETAIL_KINDS = ['planned', 'actual'] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

export const NOTE_SCOPES = ['day', 'week'] as const;
export type NoteScope = (typeof NOTE_SCOPES)[number];

export interface WorkoutType {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
  /** Rendered as a blank cell (EASY). */
  readonly hidden: boolean;
  readonly sortOrder: number;
  readonly archivedAt: string | null;
}

export interface Session {
  readonly id: string;
  /** Calendar day as YYYY-MM-DD, with no time zone. */
  readonly date: string;
  /** Orders sessions within a day; gaps are allowed. */
  readonly position: number;
  readonly sport: Sport;
  readonly skipped: boolean;
  /** Results and splits. */
  readonly notes: string;
}

export interface SessionDetail {
  readonly sessionId: string;
  readonly kind: DetailKind;
  readonly typeId: string | null;
  readonly distanceM: number | null;
  readonly durationS: number | null;
  /** The prescription, such as "4x2400 w/ 90″". */
  readonly description: string | null;
  readonly source: string;
  readonly externalId: string | null;
}

export interface Note {
  readonly scope: NoteScope;
  /** A week note uses the week's Monday. */
  readonly date: string;
  readonly body: string;
}

export type DetailKey = `${string}/${DetailKind}`;
export type NoteKey = `${NoteScope}/${string}`;

/**
 * Normalized training data with one map per SQL table. Unchanged rows keep their object identity
 * across `apply`, so `diff` and memoized views can compare rows by reference.
 */
export interface TrainingState {
  readonly workoutTypes: ReadonlyMap<string, WorkoutType>;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly details: ReadonlyMap<DetailKey, SessionDetail>;
  readonly notes: ReadonlyMap<NoteKey, Note>;
}

export const EMPTY_STATE: TrainingState = {
  workoutTypes: new Map(),
  sessions: new Map(),
  details: new Map(),
  notes: new Map(),
};

export function detailKey(sessionId: string, kind: DetailKind): DetailKey {
  return `${sessionId}/${kind}`;
}

export function noteKey(scope: NoteScope, date: string): NoteKey {
  return `${scope}/${date}`;
}

/** A session's values after applying its actual over its plan, matching the `session_effective` view. */
export interface EffectiveSession {
  readonly id: string;
  readonly date: string;
  readonly position: number;
  readonly sport: Sport;
  readonly skipped: boolean;
  readonly notes: string;
  readonly typeId: string | null;
  readonly distanceM: number | null;
  readonly durationS: number | null;
  readonly description: string | null;
}

/**
 * Computes what the session counts as: each actual field overrides the planned one when set, and a
 * skipped session has zero distance and duration.
 */
export function effectiveSession(state: TrainingState, session: Session): EffectiveSession {
  const planned = state.details.get(detailKey(session.id, 'planned'));
  const actual = state.details.get(detailKey(session.id, 'actual'));
  return {
    id: session.id,
    date: session.date,
    position: session.position,
    sport: session.sport,
    skipped: session.skipped,
    notes: session.notes,
    typeId: actual?.typeId ?? planned?.typeId ?? null,
    distanceM: session.skipped ? 0 : (actual?.distanceM ?? planned?.distanceM ?? null),
    durationS: session.skipped ? 0 : (actual?.durationS ?? planned?.durationS ?? null),
    description: actual?.description ?? planned?.description ?? null,
  };
}

interface RowChange<Table extends string, Row> {
  readonly table: Table;
  /** Null when the row was inserted. */
  readonly before: Row | null;
  /** Null when the row was deleted. */
  readonly after: Row | null;
}

export type Change =
  | RowChange<'workout_type', WorkoutType>
  | RowChange<'session', Session>
  | RowChange<'session_detail', SessionDetail>
  | RowChange<'note', Note>;

/**
 * Lists the rows that differ between two states, comparing rows by reference. Run it on the state
 * passed to `apply` and the state it returned to find the rows to write.
 */
export function diff(before: TrainingState, after: TrainingState): Change[] {
  return [
    ...diffTable('workout_type', before.workoutTypes, after.workoutTypes),
    ...diffTable('session', before.sessions, after.sessions),
    ...diffTable('session_detail', before.details, after.details),
    ...diffTable('note', before.notes, after.notes),
  ];
}

function diffTable<Table extends string, Row>(
  table: Table,
  before: ReadonlyMap<string, Row>,
  after: ReadonlyMap<string, Row>,
): RowChange<Table, Row>[] {
  const changes: RowChange<Table, Row>[] = [];
  if (before === after) {
    return changes;
  }
  for (const [key, row] of before) {
    const next = after.get(key) ?? null;
    if (next !== row) {
      changes.push({ table, before: row, after: next });
    }
  }
  for (const [key, row] of after) {
    if (!before.has(key)) {
      changes.push({ table, before: null, after: row });
    }
  }
  return changes;
}
