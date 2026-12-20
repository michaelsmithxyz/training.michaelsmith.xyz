import * as z from 'zod/mini';

import {
  DETAIL_KINDS,
  NOTE_SCOPES,
  SPORTS,
  detailKey,
  noteKey,
  type DetailKey,
  type DetailKind,
  type Note,
  type NoteKey,
  type Session,
  type SessionDetail,
  type TrainingState,
  type WorkoutType,
} from './state.ts';

const Id = z.string().check(z.minLength(1));
const Kind = z.enum(DETAIL_KINDS);

/** Detail columns to set; an omitted field keeps its value and null clears it. */
const DetailFields = z.strictObject({
  typeId: z.optional(z.nullable(Id)),
  distanceM: z.optional(z.nullable(z.number().check(z.minimum(0)))),
  durationS: z.optional(z.nullable(z.int().check(z.minimum(0)))),
  description: z.optional(z.nullable(z.string())),
  source: z.optional(z.string()),
  externalId: z.optional(z.nullable(z.string())),
});

const NewSession = z.strictObject({
  id: Id,
  date: z.iso.date(),
  position: z.int(),
  sport: z.optional(z.enum(SPORTS)),
  skipped: z.optional(z.boolean()),
  notes: z.optional(z.string()),
  planned: z.optional(DetailFields),
  actual: z.optional(DetailFields),
});

const weekNoteOnMonday = z.refine<{ scope: string; date: string }>(
  (note) => note.scope !== 'week' || isMonday(note.date),
  { message: 'A week note must use the Monday that starts the week', path: ['date'] },
);

function actionSchema<const Name extends string, const Version extends number, const Args extends z.ZodMiniType>(
  name: Name,
  version: Version,
  args: Args,
) {
  return z.strictObject({
    id: Id,
    name: z.literal(name),
    version: z.literal(version),
    createdAt: z.iso.datetime({ offset: true }),
    args,
  });
}

/**
 * Validates an action envelope and its args. Each action name maps to one args shape per version;
 * a later version of an action becomes a nested `z.discriminatedUnion('version', ...)` under the
 * same name.
 */
export const ActionSchema = z.discriminatedUnion('name', [
  actionSchema('createSession', 1, NewSession),
  actionSchema(
    'patchSession',
    1,
    z.strictObject({
      id: Id,
      sport: z.optional(z.enum(SPORTS)),
      skipped: z.optional(z.boolean()),
      notes: z.optional(z.string()),
    }),
  ),
  actionSchema('patchDetail', 1, z.strictObject({ sessionId: Id, kind: Kind, fields: DetailFields })),
  actionSchema('deleteDetail', 1, z.strictObject({ sessionId: Id, kind: Kind })),
  actionSchema('deleteSession', 1, z.strictObject({ id: Id })),
  actionSchema(
    'moveSession',
    1,
    z.strictObject({
      id: Id,
      target: z.union([z.strictObject({ after: Id }), z.strictObject({ firstOn: z.iso.date() })]),
    }),
  ),
  actionSchema(
    'setNote',
    1,
    z.strictObject({ scope: z.enum(NOTE_SCOPES), date: z.iso.date(), body: z.string() }).check(weekNoteOnMonday),
  ),
  actionSchema(
    'upsertWorkoutType',
    1,
    z.strictObject({
      id: Id,
      name: z.optional(z.string().check(z.minLength(1))),
      color: z.optional(z.nullable(z.string())),
      hidden: z.optional(z.boolean()),
      sortOrder: z.optional(z.int()),
      archivedAt: z.optional(z.nullable(z.iso.datetime({ offset: true }))),
    }),
  ),
  actionSchema('deleteWorkoutType', 1, z.strictObject({ id: Id })),
  actionSchema(
    'importSheet',
    1,
    z.strictObject({
      workoutTypes: z.array(
        z.strictObject({
          id: Id,
          name: z.string().check(z.minLength(1)),
          sortOrder: z.int(),
          color: z.optional(z.nullable(z.string())),
          hidden: z.optional(z.boolean()),
        }),
      ),
      sessions: z.array(NewSession),
      notes: z.array(
        z
          .strictObject({ scope: z.enum(NOTE_SCOPES), date: z.iso.date(), body: z.string().check(z.minLength(1)) })
          .check(weekNoteOnMonday),
      ),
    }),
  ),
]);

function isMonday(date: string): boolean {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
}

export type Action = z.output<typeof ActionSchema>;
export type ActionName = Action['name'];
export type ActionArgs<Name extends ActionName> = Extract<Action, { name: Name }>['args'];

/** An action without its envelope id and timestamp, as `apply` returns for an inverse. */
export type ActionBody = Action extends infer A ? (A extends Action ? Omit<A, 'id' | 'createdAt'> : never) : never;

/** Validates untrusted input, such as a request body or a stored action, as an action. */
export function parseAction(input: unknown) {
  return ActionSchema.safeParse(input);
}

/** Thrown when an action does not fit the state, such as a patch to a session that doesn't exist. */
export class ApplyError extends Error {
  override name = 'ApplyError';
}

export interface Applied {
  readonly state: TrainingState;
  /** Applying this to `state` restores the state `apply` received; null when the action can't be undone. */
  readonly inverse: ActionBody | null;
}

/**
 * Applies an action and returns the new state with the action that undoes it. The input state is
 * left unchanged, and rows the action doesn't touch keep their identity. Throws ApplyError when
 * the action refers to rows that are missing or already exist.
 */
export function apply(state: TrainingState, action: ActionBody): Applied {
  switch (action.name) {
    case 'createSession':
      return createSession(state, action.args);
    case 'patchSession':
      return patchSession(state, action.args);
    case 'patchDetail':
      return patchDetail(state, action.args);
    case 'deleteDetail':
      return deleteDetail(state, action.args);
    case 'deleteSession':
      return deleteSession(state, action.args);
    case 'moveSession':
      return moveSession(state, action.args);
    case 'setNote':
      return setNote(state, action.args);
    case 'upsertWorkoutType':
      return upsertWorkoutType(state, action.args);
    case 'deleteWorkoutType':
      return deleteWorkoutType(state, action.args);
    case 'importSheet':
      return importSheet(state, action.args);
  }
}

function createSession(state: TrainingState, args: ActionArgs<'createSession'>): Applied {
  const sessions = new Map(state.sessions);
  const details = new Map(state.details);
  addSession(sessions, details, args);
  return {
    state: { ...state, sessions, details },
    inverse: { name: 'deleteSession', version: 1, args: { id: args.id } },
  };
}

/** Adds a session and its details to the maps, throwing ApplyError if the session id is taken. */
function addSession(
  sessions: Map<string, Session>,
  details: Map<DetailKey, SessionDetail>,
  args: ActionArgs<'createSession'>,
): void {
  if (sessions.has(args.id)) {
    throw new ApplyError(`Session ${args.id} already exists`);
  }
  sessions.set(args.id, {
    id: args.id,
    date: args.date,
    position: args.position,
    sport: args.sport ?? 'run',
    skipped: args.skipped ?? false,
    notes: args.notes ?? '',
  });
  for (const kind of DETAIL_KINDS) {
    const fields = args[kind];
    if (fields) {
      details.set(detailKey(args.id, kind), patchRow(emptyDetail(args.id, kind), fields).next);
    }
  }
}

function patchSession(state: TrainingState, args: ActionArgs<'patchSession'>): Applied {
  const { id, ...fields } = args;
  const { next, previous } = patchRow(requireSession(state, id), fields);
  return {
    state: { ...state, sessions: new Map(state.sessions).set(id, next) },
    inverse: { name: 'patchSession', version: 1, args: { id, ...previous } },
  };
}

function patchDetail(state: TrainingState, args: ActionArgs<'patchDetail'>): Applied {
  const { sessionId, kind, fields } = args;
  requireSession(state, sessionId);
  const key = detailKey(sessionId, kind);
  const existing = state.details.get(key);
  const { next, previous } = patchRow(existing ?? emptyDetail(sessionId, kind), fields);
  return {
    state: { ...state, details: new Map(state.details).set(key, next) },
    inverse: existing
      ? { name: 'patchDetail', version: 1, args: { sessionId, kind, fields: previous } }
      : { name: 'deleteDetail', version: 1, args: { sessionId, kind } },
  };
}

function deleteDetail(state: TrainingState, args: ActionArgs<'deleteDetail'>): Applied {
  const { sessionId, kind } = args;
  const key = detailKey(sessionId, kind);
  const existing = state.details.get(key);
  if (!existing) {
    throw new ApplyError(`Session ${sessionId} has no ${kind} detail`);
  }
  const details = new Map(state.details);
  details.delete(key);
  return {
    state: { ...state, details },
    inverse: {
      name: 'patchDetail',
      version: 1,
      args: { sessionId, kind, fields: detailFields(existing) },
    },
  };
}

function deleteSession(state: TrainingState, args: ActionArgs<'deleteSession'>): Applied {
  const session = requireSession(state, args.id);
  const sessions = new Map(state.sessions);
  sessions.delete(args.id);
  const details = new Map(state.details);
  const restore: Pick<ActionArgs<'createSession'>, DetailKind> = {};
  for (const kind of DETAIL_KINDS) {
    const detail = details.get(detailKey(args.id, kind));
    if (!detail) {
      continue;
    }
    details.delete(detailKey(args.id, kind));
    restore[kind] = detailFields(detail);
  }
  return {
    state: { ...state, sessions, details },
    inverse: {
      name: 'createSession',
      version: 1,
      args: {
        id: session.id,
        date: session.date,
        position: session.position,
        sport: session.sport,
        skipped: session.skipped,
        notes: session.notes,
        ...restore,
      },
    },
  };
}

/**
 * Moves a session to just after another session (on that session's day) or to the start of a day,
 * then renumbers the positions of the target day, and of the source day when the date changes, to
 * 0..n-1. The inverse targets the session's previous neighbor, so undoing restores the old order.
 */
function moveSession(state: TrainingState, args: ActionArgs<'moveSession'>): Applied {
  const { id, target } = args;
  const session = requireSession(state, id);
  const sourceDay = sessionsOn(state, session.date);
  const predecessor = sourceDay[sourceDay.indexOf(session) - 1];

  let date: string;
  let targetDay: Session[];
  if ('after' in target) {
    if (target.after === id) {
      throw new ApplyError(`Session ${id} cannot move after itself`);
    }
    const anchor = requireSession(state, target.after);
    date = anchor.date;
    targetDay = sessionsOn(state, date).filter((other) => other !== session);
    targetDay.splice(targetDay.indexOf(anchor) + 1, 0, session);
  } else {
    date = target.firstOn;
    targetDay = [session, ...sessionsOn(state, date).filter((other) => other !== session)];
  }

  const sessions = new Map(state.sessions);
  placeSessions(sessions, date, targetDay);
  if (date !== session.date) {
    placeSessions(
      sessions,
      session.date,
      sourceDay.filter((other) => other !== session),
    );
  }
  return {
    state: { ...state, sessions },
    inverse: {
      name: 'moveSession',
      version: 1,
      args: { id, target: predecessor ? { after: predecessor.id } : { firstOn: session.date } },
    },
  };
}

/** Returns the sessions on `date`, sorted by position and then id. */
function sessionsOn(state: TrainingState, date: string): Session[] {
  return [...state.sessions.values()]
    .filter((session) => session.date === date)
    .toSorted((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Writes each session with `date` and its index as its position, replacing only rows that change. */
function placeSessions(sessions: Map<string, Session>, date: string, day: readonly Session[]): void {
  day.forEach((session, position) => {
    if (session.date !== date || session.position !== position) {
      sessions.set(session.id, { ...session, date, position });
    }
  });
}

function setNote(state: TrainingState, args: ActionArgs<'setNote'>): Applied {
  const { scope, date, body } = args;
  const key = noteKey(scope, date);
  const previousBody = state.notes.get(key)?.body ?? '';
  const notes = new Map(state.notes);
  if (body === '') {
    notes.delete(key);
  } else if (body !== previousBody) {
    notes.set(key, { scope, date, body });
  }
  return {
    state: { ...state, notes },
    inverse: { name: 'setNote', version: 1, args: { scope, date, body: previousBody } },
  };
}

function upsertWorkoutType(state: TrainingState, args: ActionArgs<'upsertWorkoutType'>): Applied {
  const { id, ...fields } = args;
  if (fields.name !== undefined) {
    for (const other of state.workoutTypes.values()) {
      if (other.id !== id && other.name === fields.name) {
        throw new ApplyError(`Workout type ${other.id} is already named ${fields.name}`);
      }
    }
  }
  const existing = state.workoutTypes.get(id);
  if (!existing) {
    const { name, sortOrder } = fields;
    if (name === undefined || sortOrder === undefined) {
      throw new ApplyError(`Creating workout type ${id} requires a name and sortOrder`);
    }
    const created: WorkoutType = {
      id,
      name,
      sortOrder,
      color: fields.color ?? null,
      hidden: fields.hidden ?? false,
      archivedAt: fields.archivedAt ?? null,
    };
    return {
      state: { ...state, workoutTypes: new Map(state.workoutTypes).set(id, created) },
      inverse: { name: 'deleteWorkoutType', version: 1, args: { id } },
    };
  }
  const { next, previous } = patchRow(existing, fields);
  return {
    state: { ...state, workoutTypes: new Map(state.workoutTypes).set(id, next) },
    inverse: { name: 'upsertWorkoutType', version: 1, args: { id, ...previous } },
  };
}

function deleteWorkoutType(state: TrainingState, args: ActionArgs<'deleteWorkoutType'>): Applied {
  const existing = state.workoutTypes.get(args.id);
  if (!existing) {
    throw new ApplyError(`Workout type ${args.id} does not exist`);
  }
  for (const detail of state.details.values()) {
    if (detail.typeId === args.id) {
      throw new ApplyError(`Workout type ${args.id} is used by session ${detail.sessionId}`);
    }
  }
  const workoutTypes = new Map(state.workoutTypes);
  workoutTypes.delete(args.id);
  return {
    state: { ...state, workoutTypes },
    inverse: { name: 'upsertWorkoutType', version: 1, args: { ...existing } },
  };
}

/**
 * Loads a sheet's history into a log that has no sessions or notes yet, creating its extra workout types
 * first. The import starts the log's history, so it has no inverse: to redo an import, start over with an
 * empty log.
 */
function importSheet(state: TrainingState, args: ActionArgs<'importSheet'>): Applied {
  if (state.sessions.size > 0 || state.notes.size > 0) {
    throw new ApplyError('A sheet can only be imported into a log with no sessions or notes');
  }
  const workoutTypes = new Map(state.workoutTypes);
  for (const type of args.workoutTypes) {
    if (workoutTypes.has(type.id)) {
      throw new ApplyError(`Workout type ${type.id} already exists`);
    }
    for (const other of workoutTypes.values()) {
      if (other.name === type.name) {
        throw new ApplyError(`Workout type ${other.id} is already named ${type.name}`);
      }
    }
    workoutTypes.set(type.id, {
      id: type.id,
      name: type.name,
      sortOrder: type.sortOrder,
      color: type.color ?? null,
      hidden: type.hidden ?? false,
      archivedAt: null,
    });
  }
  const sessions = new Map<string, Session>();
  const details = new Map<DetailKey, SessionDetail>();
  for (const session of args.sessions) {
    addSession(sessions, details, session);
  }
  const notes = new Map<NoteKey, Note>();
  for (const note of args.notes) {
    const key = noteKey(note.scope, note.date);
    if (notes.has(key)) {
      throw new ApplyError(`The import has two ${note.scope} notes on ${note.date}`);
    }
    notes.set(key, note);
  }
  return { state: { workoutTypes, sessions, details, notes }, inverse: null };
}

function requireSession(state: TrainingState, id: string): Session {
  const session = state.sessions.get(id);
  if (!session) {
    throw new ApplyError(`Session ${id} does not exist`);
  }
  return session;
}

function emptyDetail(sessionId: string, kind: DetailKind): SessionDetail {
  return {
    sessionId,
    kind,
    typeId: null,
    distanceM: null,
    durationS: null,
    description: null,
    source: 'manual',
    externalId: null,
  };
}

function detailFields(detail: SessionDetail) {
  return {
    typeId: detail.typeId,
    distanceM: detail.distanceM,
    durationS: detail.durationS,
    description: detail.description,
    source: detail.source,
    externalId: detail.externalId,
  };
}

/**
 * Sets each defined field on a copy of `row` and returns it with the previous values of the fields
 * that changed. Returns `row` itself when nothing changes.
 */
function patchRow<Row extends object, Key extends keyof Row>(
  row: Row,
  fields: { readonly [K in Key]?: Row[K] | undefined },
): { next: Row; previous: { [K in Key]?: Row[K] } } {
  const next = { ...row };
  const previous: { [K in Key]?: Row[K] } = {};
  let changed = false;
  for (const key in fields) {
    const value = fields[key];
    if (value === undefined || Object.is(value, row[key])) {
      continue;
    }
    previous[key] = row[key];
    next[key] = value;
    changed = true;
  }
  return { next: changed ? next : row, previous };
}
