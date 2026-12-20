import {
  formatDuration,
  metersToMiles,
  milesToMeters,
  parseDuration,
  uuidv7,
  type Action,
  type ActionBody,
  type ActionResult,
  type Session,
  type SessionDetail,
  type Snapshot,
  type WorkoutType,
} from '@michaelsmithxyz/training-model';
import { McpServer, createMcpHandler, type CallToolResult } from '@modelcontextprotocol/server';
// The MCP SDK requires schemas that implement Standard JSON Schema, which zod/mini schemas don't.
import * as z from 'zod';

/** The training log operations the MCP tools use: the subset of `TrainingLog` they call. */
export interface McpLog {
  snapshot(from: string, to: string): Promise<Snapshot>;
  workoutTypes(): Promise<WorkoutType[]>;
  applyActions(actions: Action[]): Promise<ActionResult[]>;
}

const MAX_RANGE_DAYS = 366;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const IsoDate = z.iso.date();
const SessionId = z.string().min(1).describe('The session `id` from get_log.');
const Sport = z.enum(['run', 'strength', 'cross_train']);

const DetailInput = z
  .object({
    type: z.string().nullable().optional().describe("A workout type name from get_log's `workoutTypes`."),
    distanceMi: z.number().nonnegative().nullable().optional().describe('Distance in miles.'),
    duration: z
      .string()
      .nullable()
      .optional()
      .describe('Duration as minutes ("45"), minutes and seconds ("45:30"), or hours ("1:02:30").'),
    description: z.string().nullable().optional().describe('The workout, such as "4x2400 w/ 90″".'),
  })
  .strict()
  .describe('Fields to set. An omitted field keeps its current value, and null clears it.');

const GetLogInput = z
  .object({
    from: IsoDate.describe('First day to include, as YYYY-MM-DD.'),
    to: IsoDate.describe('Last day to include, as YYYY-MM-DD.'),
  })
  .refine(({ from, to }) => from <= to, { message: '`from` must not be after `to`', path: ['to'] })
  .refine(({ from, to }) => Date.parse(to) - Date.parse(from) < MAX_RANGE_DAYS * MS_PER_DAY, {
    message: `The range must span at most ${MAX_RANGE_DAYS} days`,
    path: ['to'],
  });

const CreateSessionInput = z.object({
  date: IsoDate.describe('The day of the session, as YYYY-MM-DD.'),
  sport: Sport.optional().describe('Defaults to run.'),
  planned: DetailInput.optional(),
  actual: DetailInput.optional(),
  skipped: z.boolean().optional(),
  notes: z.string().optional().describe('Results and splits.'),
});

const UpdateSessionInput = z.object({
  id: SessionId,
  sport: Sport.optional(),
  skipped: z.boolean().optional(),
  notes: z.string().optional().describe('Replaces the notes; an empty string clears them.'),
  planned: DetailInput.nullable().optional().describe('Fields of the plan to change, or null to remove the plan.'),
  actual: DetailInput.nullable().optional().describe('Fields of the recorded result to change, or null to remove it.'),
});

const SetNoteInput = z.object({
  scope: z.enum(['day', 'week']),
  date: IsoDate.describe('The day, or for a week note any day in that week, as YYYY-MM-DD.'),
  body: z.string().describe('Replaces the note; an empty string deletes it.'),
});

const GET_LOG_DESCRIPTION = `Reads the athlete's training log for a date range of at most ${MAX_RANGE_DAYS} days.

The log mirrors a running training spreadsheet organized by ISO week (Monday through Sunday). It returns \`days\`, \
which lists only days that have sessions or a note; \`weekNotes\`, keyed by each week's Monday, for every week that \
overlaps the range; and \`workoutTypes\`, the type names the write tools accept.

Each session has an \`id\` for the write tools, a sport (run, strength, or cross_train), and up to two details: \
\`planned\` is what the plan prescribed, and \`actual\` holds any values the athlete recorded afterward that differ \
from the plan. Each detail has a workout type name (such as EASY, THRESHOLD, or LONG), a distance in miles, a \
duration as h:mm:ss or m:ss, and a free-text description of the workout, such as "4x2400 w/ 90″".

The athlete rarely fills in \`actual\`, so a session without one is not evidence that it was completed as planned: \
it only means nothing was recorded there. Results, splits, and whether a workout was cut short are usually written \
in the session's notes or the week's note instead. A session marked skipped didn't happen. Sessions dated after \
today are still planned.`;

const WRITE_NOTE = `The change syncs to the athlete's open calendar, where they can undo it.`;

/**
 * Serves one MCP request over the Streamable HTTP transport, with tools that read and edit the training log through
 * `log`. The caller must authenticate the request first.
 */
export function handleMcp(request: Request, log: McpLog): Promise<Response> {
  return createMcpHandler(() => {
    const server = new McpServer({ name: 'training-log', version: '1.1.0' });

    server.registerTool(
      'get_log',
      {
        title: 'Read training log',
        description: GET_LOG_DESCRIPTION,
        inputSchema: GetLogInput,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ from, to }) => textResult(JSON.stringify(logView(await log.snapshot(from, to)))),
    );

    server.registerTool(
      'create_session',
      {
        title: 'Add session',
        description: `Adds a session to a day, after any sessions already on it. Returns the new session's id. ${WRITE_NOTE}`,
        inputSchema: CreateSessionInput,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ date, sport, planned, actual, skipped, notes }) => {
        const day = await log.snapshot(date, date);
        const id = uuidv7();
        await apply(log, [
          {
            name: 'createSession',
            version: 1,
            args: {
              id,
              date,
              position: Math.max(-1, ...day.sessions.map((session) => session.position)) + 1,
              ...(sport && { sport }),
              ...(skipped !== undefined && { skipped }),
              ...(notes !== undefined && { notes }),
              ...(planned && { planned: detailFields(planned, day.workoutTypes) }),
              ...(actual && { actual: detailFields(actual, day.workoutTypes) }),
            },
          },
        ]);
        return textResult(`Created session ${id} on ${date}.`);
      },
    );

    server.registerTool(
      'update_session',
      {
        title: 'Edit session',
        description: `Changes a session's sport, skipped flag, notes, plan, or recorded result. Only the fields you pass \
change. ${WRITE_NOTE}`,
        inputSchema: UpdateSessionInput,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ id, sport, skipped, notes, planned, actual }) => {
        const types =
          typeof planned?.type === 'string' || typeof actual?.type === 'string' ? await log.workoutTypes() : [];
        const details = [
          ['planned', planned],
          ['actual', actual],
        ] as const;
        const bodies: ActionBody[] = [];
        // Deleting a detail that doesn't exist is the edit most likely to be rejected, so it goes first, before
        // anything else in the call has been applied.
        for (const [kind, input] of details) {
          if (input === null) {
            bodies.push({ name: 'deleteDetail', version: 1, args: { sessionId: id, kind } });
          }
        }
        if (sport !== undefined || skipped !== undefined || notes !== undefined) {
          bodies.push({
            name: 'patchSession',
            version: 1,
            args: {
              id,
              ...(sport && { sport }),
              ...(skipped !== undefined && { skipped }),
              ...(notes !== undefined && { notes }),
            },
          });
        }
        for (const [kind, input] of details) {
          if (input) {
            bodies.push({
              name: 'patchDetail',
              version: 1,
              args: { sessionId: id, kind, fields: detailFields(input, types) },
            });
          }
        }
        if (bodies.length === 0) {
          throw new Error('Pass at least one field to change.');
        }
        await apply(log, bodies);
        return textResult(`Updated session ${id}.`);
      },
    );

    server.registerTool(
      'delete_session',
      {
        title: 'Delete session',
        description: `Deletes a session with its plan, result, and notes. ${WRITE_NOTE}`,
        inputSchema: z.object({ id: SessionId }),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ id }) => {
        await apply(log, [{ name: 'deleteSession', version: 1, args: { id } }]);
        return textResult(`Deleted session ${id}.`);
      },
    );

    server.registerTool(
      'set_note',
      {
        title: 'Set note',
        description: `Replaces a day's note or a week's note. Day notes usually mark why a day had no run, such as \
"Travel" or "Sick". Week notes hold workout results and splits. ${WRITE_NOTE}`,
        inputSchema: SetNoteInput,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ scope, date, body }) => {
        const noteDate = scope === 'week' ? mondayOf(date) : date;
        await apply(log, [{ name: 'setNote', version: 1, args: { scope, date: noteDate, body } }]);
        const target = scope === 'week' ? `the week of ${noteDate}` : noteDate;
        return textResult(body === '' ? `Deleted the note for ${target}.` : `Set the note for ${target}.`);
      },
    );

    return server;
  }).fetch(request);
}

function textResult(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] };
}

/**
 * Applies the actions in order, stamped with new ids, and throws an error describing the first rejection and how many
 * actions before it were applied. The MCP server reports a thrown error to the client as a failed tool call.
 */
async function apply(log: McpLog, bodies: readonly ActionBody[]): Promise<void> {
  const createdAt = new Date().toISOString();
  const results = await log.applyActions(bodies.map((body): Action => ({ ...body, id: uuidv7(), createdAt })));
  const rejectedAt = results.findIndex((result) => result.status === 'rejected');
  const rejected = results[rejectedAt];
  if (rejected?.status === 'rejected') {
    const applied = rejectedAt === 0 ? '' : ` ${rejectedAt} earlier change(s) from this call were applied.`;
    throw new Error(`The log rejected the change: ${rejected.reason}.${applied}`);
  }
}

/** Converts tool input to detail columns: type names to ids, miles to meters, and duration text to seconds. */
function detailFields(input: z.output<typeof DetailInput>, types: readonly WorkoutType[]) {
  const { type, distanceMi, duration, description } = input;
  return {
    ...(type !== undefined && { typeId: type === null ? null : typeId(type, types) }),
    ...(distanceMi !== undefined && { distanceM: distanceMi === null ? null : milesToMeters(distanceMi) }),
    ...(duration !== undefined && { durationS: duration === null ? null : durationSeconds(duration) }),
    ...(description !== undefined && { description }),
  };
}

function typeId(name: string, types: readonly WorkoutType[]): string {
  const active = types.filter((type) => type.archivedAt === null);
  const match = active.find((type) => type.name.toLowerCase() === name.trim().toLowerCase());
  if (match === undefined) {
    throw new Error(`Unknown workout type "${name}". Use one of: ${active.map((type) => type.name).join(', ')}.`);
  }
  return match.id;
}

function durationSeconds(text: string): number | null {
  const seconds = parseDuration(text);
  if (seconds === undefined) {
    throw new Error(`"${text}" is not a duration. Use minutes ("45"), m:ss ("45:30"), or h:mm:ss ("1:02:30").`);
  }
  return seconds;
}

function mondayOf(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

// Optional fields are left undefined rather than null so that JSON.stringify omits them.
interface DetailView {
  type: string | undefined;
  distanceMi: number | undefined;
  duration: string | undefined;
  description: string | undefined;
}

interface SessionView {
  id: string;
  sport: Session['sport'];
  skipped: true | undefined;
  planned: DetailView | undefined;
  actual: DetailView | undefined;
  notes: string | undefined;
}

interface DayView {
  date: string;
  note: string | undefined;
  sessions: SessionView[];
}

interface LogView {
  days: DayView[];
  weekNotes: { weekOf: string; body: string }[];
  workoutTypes: string[];
}

/** Groups a snapshot's sessions and day notes by date, resolves workout type names, and converts units. */
function logView(snapshot: Snapshot): LogView {
  const typeNames = new Map(snapshot.workoutTypes.map((type) => [type.id, type.name]));
  const details = new Map(snapshot.details.map((detail) => [`${detail.sessionId}/${detail.kind}`, detail]));
  const dayNotes = new Map(
    snapshot.notes.filter((note) => note.scope === 'day' && note.body !== '').map((note) => [note.date, note.body]),
  );

  const days = new Map<string, DayView>();
  const dayView = (date: string): DayView => {
    let day = days.get(date);
    if (day === undefined) {
      day = { date, note: dayNotes.get(date), sessions: [] };
      days.set(date, day);
    }
    return day;
  };

  const detailView = (detail: SessionDetail | undefined): DetailView | undefined =>
    detail && {
      type: detail.typeId === null ? undefined : (typeNames.get(detail.typeId) ?? detail.typeId),
      distanceMi: detail.distanceM === null ? undefined : Number(metersToMiles(detail.distanceM).toFixed(2)),
      duration: detail.durationS === null ? undefined : formatDuration(detail.durationS),
      description: nonEmpty(detail.description),
    };

  for (const session of snapshot.sessions) {
    dayView(session.date).sessions.push({
      id: session.id,
      sport: session.sport,
      skipped: session.skipped || undefined,
      planned: detailView(details.get(`${session.id}/planned`)),
      actual: detailView(details.get(`${session.id}/actual`)),
      notes: nonEmpty(session.notes),
    });
  }
  for (const date of dayNotes.keys()) {
    dayView(date);
  }

  return {
    days: [...days.values()].toSorted((a, b) => a.date.localeCompare(b.date)),
    weekNotes: snapshot.notes
      .filter((note) => note.scope === 'week' && note.body !== '')
      .map((note) => ({ weekOf: note.date, body: note.body })),
    workoutTypes: snapshot.workoutTypes.filter((type) => type.archivedAt === null).map((type) => type.name),
  };
}

function nonEmpty(text: string | null | undefined): string | undefined {
  return text === null || text === undefined || text === '' ? undefined : text;
}
