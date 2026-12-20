import {
  DETAIL_KINDS,
  detailKey,
  metersToMiles,
  type ActionArgs,
  type Note,
  type Session,
  type SessionDetail,
} from '@michaelsmithxyz/training-model';

import {
  SEEDED_TYPE_IDS,
  parseYearTab,
  workoutTypeId,
  type ReviewItem,
  type ReviewKind,
  type SheetWeek,
} from './sheet.ts';

export type ImportArgs = ActionArgs<'importSheet'>;

/** A review item from one tab, or a week that more than one tab contains (`duplicate`, with no cell). */
export interface ImportReviewItem extends Omit<ReviewItem, 'cell' | 'kind'> {
  readonly file: string;
  readonly cell: string | null;
  readonly kind: ReviewKind | 'duplicate';
}

/** A week the import includes, from the first tab that contains it. */
export interface ImportWeek extends SheetWeek {
  readonly file: string;
  /** The sum of the week's planned distances, to compare with the sheet's `totalMiles`. */
  readonly plannedMiles: number;
}

export interface SheetImport {
  readonly args: ImportArgs;
  /** In tab order, then week order. */
  readonly weeks: readonly ImportWeek[];
  readonly review: readonly ImportReviewItem[];
}

const DAY_MS = 86_400_000;

/**
 * Parses year tab CSV exports and merges them into the args of one `importSheet` action. When several tabs
 * contain the same week, the first tab's copy is kept and the others are listed for review as duplicates.
 * Workout types the seeds lack, from the tabs' Settings lists or from their cells, are created after the
 * seeds. Throws, naming the file, when a tab is not a year tab.
 */
export function buildSheetImport(tabs: readonly { readonly file: string; readonly csv: string }[]): SheetImport {
  const sessions: ImportArgs['sessions'][number][] = [];
  const notes: Note[] = [];
  const weeks: ImportWeek[] = [];
  const review: ImportReviewItem[] = [];
  const typeNames = new Map<string, string>();
  const kept = new Map<string, { file: string; content: string }>();

  for (const { file, csv } of tabs) {
    let tab;
    try {
      tab = parseYearTab(csv);
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    review.push(...tab.review.map((item) => ({ file, ...item })));
    for (const name of tab.workoutTypeNames) {
      if (!typeNames.has(workoutTypeId(name))) {
        typeNames.set(workoutTypeId(name), name);
      }
    }

    const details = new Map(tab.details.map((detail) => [detailKey(detail.sessionId, detail.kind), detail]));
    const byWeek = Map.groupBy(
      [...tab.sessions.map((session) => ({ session })), ...tab.notes.map((note) => ({ note }))],
      (row) => weekStart('session' in row ? row.session.date : row.note.date),
    );
    for (const week of tab.weeks) {
      const rows = byWeek.get(week.monday) ?? [];
      const weekSessions = rows.flatMap((row) => ('session' in row ? [newSession(row.session, details)] : []));
      const weekNotes = rows.flatMap((row) => ('note' in row ? [row.note] : []));
      const content = JSON.stringify([weekSessions, weekNotes]);
      const first = kept.get(week.monday);
      if (first) {
        const same = first.content === content ? 'the same' : 'different';
        review.push({
          file,
          cell: null,
          kind: 'duplicate',
          text: `Week ${week.number}`,
          message: `The week of ${week.monday} is also in ${first.file} with ${same} content; kept the copy from ${first.file}`,
        });
        continue;
      }
      kept.set(week.monday, { file, content });
      sessions.push(...weekSessions);
      notes.push(...weekNotes);
      const plannedMeters = weekSessions.reduce((sum, session) => sum + (session.planned?.distanceM ?? 0), 0);
      weeks.push({ ...week, file, plannedMiles: metersToMiles(plannedMeters) });
    }
  }

  for (const session of sessions) {
    const typeId = session.planned?.typeId;
    if (typeId !== undefined && typeId !== null && !typeNames.has(typeId)) {
      typeNames.set(typeId, typeId.replaceAll('-', ' ').toUpperCase());
    }
  }
  const workoutTypes = [...typeNames]
    .filter(([id]) => !SEEDED_TYPE_IDS.has(id))
    .map(([id, name], index) => ({ id, name, sortOrder: SEEDED_TYPE_IDS.size + index }));

  return { args: { workoutTypes, sessions, notes }, weeks, review };
}

/** Converts a parsed session and its details to `importSheet` args, leaving out default and null values. */
function newSession(session: Session, details: ReadonlyMap<string, SessionDetail>): ImportArgs['sessions'][number] {
  const args: ImportArgs['sessions'][number] = {
    id: session.id,
    date: session.date,
    position: session.position,
    ...(session.sport !== 'run' && { sport: session.sport }),
    ...(session.skipped && { skipped: true }),
    ...(session.notes !== '' && { notes: session.notes }),
  };
  for (const kind of DETAIL_KINDS) {
    const detail = details.get(detailKey(session.id, kind));
    if (!detail) {
      continue;
    }
    args[kind] = {
      ...(detail.typeId !== null && { typeId: detail.typeId }),
      ...(detail.distanceM !== null && { distanceM: detail.distanceM }),
      ...(detail.durationS !== null && { durationS: detail.durationS }),
      ...(detail.description !== null && { description: detail.description }),
      source: detail.source,
      ...(detail.externalId !== null && { externalId: detail.externalId }),
    };
  }
  return args;
}

function weekStart(date: string): string {
  const ms = Date.parse(date);
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}
