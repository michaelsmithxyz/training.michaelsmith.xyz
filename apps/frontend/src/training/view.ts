import {
  detailKey,
  effectiveSession,
  isoWeekKey,
  isoWeekOf,
  isoWeeksInYear,
  metersToMiles,
  milesToMeters,
  mondayOf,
  noteKey,
  type ActionBody,
  type IsoWeekKey,
  type Session,
  type SessionDetail,
  type TrainingState,
  type WorkoutType,
} from '@michaelsmithxyz/training-model';

/** Day of the ISO week, where 0 is Monday and 6 is Sunday. */
export type DayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const DAY_INDEXES: readonly DayIndex[] = [0, 1, 2, 3, 4, 5, 6];

type PerDay<T> = readonly [T, T, T, T, T, T, T];

/** What a calendar day cell shows, plus the rows an edit to it needs. */
export interface DayView {
  readonly date: string;
  /** The day's first session (lowest position, then id), which the cells show. */
  readonly session: Session | null;
  readonly planned: SessionDetail | null;
  readonly actual: SessionDetail | null;
  /** The position that puts a new session after the day's existing ones. */
  readonly nextPosition: number;
  /** The first session's effective workout type. */
  readonly typeId: string | null;
  /** The first session's effective distance in miles. */
  readonly miles: number | null;
  /** The first session's effective description, or the day note when the day has no session. */
  readonly description: string;
  readonly dayNote: string;
}

export interface WeekView {
  readonly key: IsoWeekKey;
  readonly number: number;
  /** The week's Monday as YYYY-MM-DD. */
  readonly monday: string;
  readonly days: PerDay<DayView>;
  readonly notes: string;
  /** Effective distance of every run session in the week, in miles. */
  readonly totalMiles: number;
}

const DAY_MS = 86_400_000;

/**
 * Derives the calendar rows of an ISO year from the state. A week whose view is unchanged from the
 * same week in `previous` is returned as that same object, so memoized week rows skip re-rendering.
 */
export function yearWeeks(state: TrainingState, year: number, previous: readonly WeekView[]): WeekView[] {
  const byDate = sessionsByDate(state.sessions.values());
  return Array.from({ length: isoWeeksInYear(year) }, (_, i) => {
    const week = { year, week: i + 1 };
    const next = weekView(state, byDate, week.week, isoWeekKey(week), mondayOf(week).getTime());
    const old = previous[i];
    return old && sameWeek(old, next) ? old : next;
  });
}

/** Groups sessions by date, each day ordered by position and then id. */
function sessionsByDate(sessions: Iterable<Session>): Map<string, Session[]> {
  const byDate = new Map<string, Session[]>();
  for (const session of sessions) {
    const day = byDate.get(session.date);
    if (day) {
      day.push(session);
    } else {
      byDate.set(session.date, [session]);
    }
  }
  for (const day of byDate.values()) {
    day.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return byDate;
}

function weekView(
  state: TrainingState,
  byDate: ReadonlyMap<string, readonly Session[]>,
  number: number,
  key: IsoWeekKey,
  mondayMs: number,
): WeekView {
  let totalMeters = 0;
  const day = (index: DayIndex): DayView => {
    const date = new Date(mondayMs + index * DAY_MS).toISOString().slice(0, 10);
    const sessions = byDate.get(date) ?? [];
    for (const session of sessions) {
      if (session.sport === 'run') {
        totalMeters += effectiveSession(state, session).distanceM ?? 0;
      }
    }
    return dayView(state, date, sessions);
  };
  const days = [day(0), day(1), day(2), day(3), day(4), day(5), day(6)] as const;
  const monday = days[0].date;
  return {
    key,
    number,
    monday,
    days,
    notes: state.notes.get(noteKey('week', monday))?.body ?? '',
    totalMiles: roundMiles(totalMeters),
  };
}

function dayView(state: TrainingState, date: string, sessions: readonly Session[]): DayView {
  const dayNote = state.notes.get(noteKey('day', date))?.body ?? '';
  const session = sessions[0];
  if (!session) {
    return {
      date,
      session: null,
      planned: null,
      actual: null,
      nextPosition: 0,
      typeId: null,
      miles: null,
      description: dayNote,
      dayNote,
    };
  }
  const effective = effectiveSession(state, session);
  return {
    date,
    session,
    planned: state.details.get(detailKey(session.id, 'planned')) ?? null,
    actual: state.details.get(detailKey(session.id, 'actual')) ?? null,
    nextPosition: Math.max(...sessions.map((s) => s.position)) + 1,
    typeId: effective.typeId,
    miles: effective.distanceM === null ? null : roundMiles(effective.distanceM),
    description: effective.description ?? '',
    dayNote,
  };
}

/** Converts meters to miles, dropping the floating-point noise of the round trip through meters. */
function roundMiles(meters: number): number {
  return Number(metersToMiles(meters).toFixed(6));
}

function sameWeek(a: WeekView, b: WeekView): boolean {
  return (
    a.key === b.key &&
    a.notes === b.notes &&
    a.totalMiles === b.totalMiles &&
    DAY_INDEXES.every((i) => sameDay(a.days[i], b.days[i]))
  );
}

function sameDay(a: DayView, b: DayView): boolean {
  return (
    a.date === b.date &&
    a.session === b.session &&
    a.planned === b.planned &&
    a.actual === b.actual &&
    a.nextPosition === b.nextPosition &&
    a.typeId === b.typeId &&
    a.miles === b.miles &&
    a.description === b.description &&
    a.dayNote === b.dayNote
  );
}

/** Every ISO year that has a session or note, in ascending order. */
export function yearsWithData(state: TrainingState): number[] {
  const years = new Set<number>();
  for (const { date } of [...state.sessions.values(), ...state.notes.values()]) {
    years.add(isoWeekOf(new Date(`${date}T00:00:00Z`)).year);
  }
  return [...years].toSorted((a, b) => a - b);
}

/** The workout types a day's type picker offers. */
export interface TypeChoices {
  readonly byId: ReadonlyMap<string, WorkoutType>;
  /** Non-archived, non-hidden types in sort order. */
  readonly options: readonly WorkoutType[];
  /** The hidden type (EASY) that the picker's blank option selects, or null if there is none. */
  readonly blankId: string | null;
}

export function typeChoices(types: ReadonlyMap<string, WorkoutType>): TypeChoices {
  const active = [...types.values()]
    .filter((type) => type.archivedAt === null)
    .toSorted((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  return {
    byId: types,
    options: active.filter((type) => !type.hidden),
    blankId: active.find((type) => type.hidden)?.id ?? null,
  };
}

/** Whether a day's workout type cell shows the type's name; hidden types and no type render blank. */
export function isVisibleType(choices: TypeChoices, typeId: string | null): typeId is string {
  return typeId !== null && choices.byId.get(typeId)?.hidden === false;
}

export type DayEdit =
  | { readonly field: 'typeId'; readonly value: string | null }
  | { readonly field: 'miles'; readonly value: number | null }
  | { readonly field: 'description'; readonly value: string };

/**
 * Maps an edit to a day's cells to model actions. On a day with no session, a type or distance
 * creates a session with a planned detail (taking over the day note as its description), and the
 * description edits the day note. On a day with a session, the edit patches the first session's
 * actual detail if it has one, else its planned detail; when that leaves the session with nothing to
 * show or record, the session is deleted instead.
 */
export function dayEditActions(
  day: DayView,
  edit: DayEdit,
  choices: TypeChoices,
  newSessionId: () => string,
): ActionBody[] {
  const { session } = day;
  if (!session) {
    if (edit.field === 'description') {
      return edit.value === day.dayNote
        ? []
        : [{ name: 'setNote', version: 1, args: { scope: 'day', date: day.date, body: edit.value } }];
    }
    const planned =
      edit.field === 'typeId'
        ? isVisibleType(choices, edit.value)
          ? { typeId: edit.value }
          : null
        : edit.value === null
          ? null
          : { typeId: choices.blankId, distanceM: milesToMeters(edit.value) };
    if (!planned) {
      return [];
    }
    const create: ActionBody = {
      name: 'createSession',
      version: 1,
      args: {
        id: newSessionId(),
        date: day.date,
        position: day.nextPosition,
        planned: day.dayNote === '' ? planned : { ...planned, description: day.dayNote },
      },
    };
    return day.dayNote === ''
      ? [create]
      : [create, { name: 'setNote', version: 1, args: { scope: 'day', date: day.date, body: '' } }];
  }

  const shown = edit.field === 'typeId' ? day.typeId : edit.field === 'miles' ? day.miles : day.description;
  if (edit.value === shown) {
    return [];
  }
  const fields =
    edit.field === 'typeId'
      ? { typeId: edit.value }
      : edit.field === 'miles'
        ? { distanceM: edit.value === null ? null : milesToMeters(edit.value) }
        : { description: edit.value === '' ? null : edit.value };
  const kind = day.actual ? 'actual' : 'planned';
  const planned = kind === 'planned' ? { ...day.planned, ...fields } : day.planned;
  const actual = kind === 'actual' ? { ...day.actual, ...fields } : day.actual;
  const isEmpty =
    session.sport === 'run' &&
    !session.skipped &&
    session.notes === '' &&
    isBlankDetail(choices, planned) &&
    isBlankDetail(choices, actual);
  return isEmpty
    ? [{ name: 'deleteSession', version: 1, args: { id: session.id } }]
    : [{ name: 'patchDetail', version: 1, args: { sessionId: session.id, kind, fields } }];
}

function isBlankDetail(choices: TypeChoices, detail: Partial<SessionDetail> | null): boolean {
  return (
    detail === null ||
    (!isVisibleType(choices, detail.typeId ?? null) &&
      (detail.distanceM ?? null) === null &&
      (detail.durationS ?? null) === null &&
      (detail.description ?? '') === '' &&
      (detail.externalId ?? null) === null)
  );
}
