import * as z from 'zod/mini';

import {
  DETAIL_KINDS,
  SPORTS,
  detailKey,
  type DetailKind,
  type Session,
  type SessionDetail,
  type TrainingState,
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
  actionSchema(
    'createSession',
    1,
    z.strictObject({
      id: Id,
      date: z.iso.date(),
      position: z.int(),
      sport: z.optional(z.enum(SPORTS)),
      skipped: z.optional(z.boolean()),
      notes: z.optional(z.string()),
      planned: z.optional(DetailFields),
      actual: z.optional(DetailFields),
    }),
  ),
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
]);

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
  /** Applying this to `state` restores the state `apply` received. */
  readonly inverse: ActionBody;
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
  }
}

function createSession(state: TrainingState, args: ActionArgs<'createSession'>): Applied {
  if (state.sessions.has(args.id)) throw new ApplyError(`Session ${args.id} already exists`);
  const session: Session = {
    id: args.id,
    date: args.date,
    position: args.position,
    sport: args.sport ?? 'run',
    skipped: args.skipped ?? false,
    notes: args.notes ?? '',
  };
  const details = new Map(state.details);
  for (const kind of DETAIL_KINDS) {
    const fields = args[kind];
    if (fields) details.set(detailKey(args.id, kind), patchRow(emptyDetail(args.id, kind), fields).next);
  }
  return {
    state: { ...state, sessions: new Map(state.sessions).set(args.id, session), details },
    inverse: { name: 'deleteSession', version: 1, args: { id: args.id } },
  };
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
  if (!existing) throw new ApplyError(`Session ${sessionId} has no ${kind} detail`);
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
    if (!detail) continue;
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

function requireSession(state: TrainingState, id: string): Session {
  const session = state.sessions.get(id);
  if (!session) throw new ApplyError(`Session ${id} does not exist`);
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
    if (value === undefined || Object.is(value, row[key])) continue;
    previous[key] = row[key];
    next[key] = value;
    changed = true;
  }
  return { next: changed ? next : row, previous };
}
