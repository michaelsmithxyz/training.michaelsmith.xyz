import * as z from 'zod/mini';

import { ActionSchema } from './actions.ts';
import {
  DETAIL_KINDS,
  NOTE_SCOPES,
  SPORTS,
  detailKey,
  noteKey,
  type Note,
  type Session,
  type SessionDetail,
  type TrainingState,
  type WorkoutType,
} from './state.ts';

const Seq = z.int().check(z.minimum(0));

const WorkoutTypeSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  color: z.nullable(z.string()),
  hidden: z.boolean(),
  sortOrder: z.int(),
  archivedAt: z.nullable(z.string()),
}) satisfies z.ZodMiniType<WorkoutType>;

const SessionSchema = z.strictObject({
  id: z.string(),
  date: z.iso.date(),
  position: z.int(),
  sport: z.enum(SPORTS),
  skipped: z.boolean(),
  notes: z.string(),
}) satisfies z.ZodMiniType<Session>;

const SessionDetailSchema = z.strictObject({
  sessionId: z.string(),
  kind: z.enum(DETAIL_KINDS),
  typeId: z.nullable(z.string()),
  distanceM: z.nullable(z.number()),
  durationS: z.nullable(z.int()),
  description: z.nullable(z.string()),
  source: z.string(),
  externalId: z.nullable(z.string()),
}) satisfies z.ZodMiniType<SessionDetail>;

const NoteSchema = z.strictObject({
  scope: z.enum(NOTE_SCOPES),
  date: z.iso.date(),
  body: z.string(),
}) satisfies z.ZodMiniType<Note>;

/**
 * Validates the `GET /snapshot` response: the rows for a date range, every workout type, and `seq`,
 * the last action the rows include. Pull actions after `seq` to bring the snapshot up to date.
 */
export const SnapshotSchema = z.strictObject({
  seq: Seq,
  workoutTypes: z.array(WorkoutTypeSchema),
  sessions: z.array(SessionSchema),
  details: z.array(SessionDetailSchema),
  notes: z.array(NoteSchema),
});

export type Snapshot = z.output<typeof SnapshotSchema>;

export function stateFromSnapshot(snapshot: Snapshot): TrainingState {
  return {
    workoutTypes: new Map(snapshot.workoutTypes.map((type) => [type.id, type])),
    sessions: new Map(snapshot.sessions.map((session) => [session.id, session])),
    details: new Map(snapshot.details.map((detail) => [detailKey(detail.sessionId, detail.kind), detail])),
    notes: new Map(snapshot.notes.map((note) => [noteKey(note.scope, note.date), note])),
  };
}

/** Returns the snapshot `stateFromSnapshot` turns back into `state`, with `seq` the last action it includes. */
export function snapshotFromState(state: TrainingState, seq: number): Snapshot {
  return {
    seq,
    workoutTypes: [...state.workoutTypes.values()],
    sessions: [...state.sessions.values()],
    details: [...state.details.values()],
    notes: [...state.notes.values()],
  };
}

/**
 * Validates the `GET /actions` response: logged actions in `seq` order, each with the envelope it was
 * posted with. When `hasMore` is true, request the next page with `since` set to the last `seq`.
 * Parsing fails if any action has a name or version this code doesn't know.
 */
export const ActionPageSchema = z.strictObject({
  actions: z.array(z.strictObject({ seq: Seq, action: ActionSchema })),
  hasMore: z.boolean(),
});

export type ActionPage = z.output<typeof ActionPageSchema>;
export type LoggedAction = ActionPage['actions'][number];

/**
 * Validates the `POST /actions` response: one result per action handled, in the order posted. `applied`
 * and `duplicate` carry the action's seq in the log; `duplicate` means an earlier request already applied
 * an action with the same id. A batch stops at its first `rejected` action, so the results can end early.
 */
export const ActionResultsSchema = z.strictObject({
  results: z.array(
    z.discriminatedUnion('status', [
      z.strictObject({ id: z.string(), status: z.enum(['applied', 'duplicate']), seq: Seq }),
      z.strictObject({ id: z.string(), status: z.literal('rejected'), reason: z.string() }),
    ]),
  ),
});

export type ActionResult = z.output<typeof ActionResultsSchema>['results'][number];

/**
 * A failed request. `offline`: the request didn't reach the server. `unauthorized`: the server, or the
 * sign-in proxy in front of it, refused the credentials. `invalid`: the server refused the request itself
 * (HTTP 400), so sending it again unchanged fails the same way. `server`: any other unsuccessful response.
 */
export class TransportError extends Error {
  override name = 'TransportError';
  readonly kind: 'offline' | 'unauthorized' | 'invalid' | 'server';

  constructor(kind: TransportError['kind'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}
