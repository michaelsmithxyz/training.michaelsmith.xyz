import {
  detailKey,
  effectiveSession,
  formatDistance,
  isoWeekKey,
  isoWeekOf,
  isoWeeksInYear,
  metersToMiles,
  milesToMeters,
  mondayOf,
  noteKey,
  type ActionBody,
  type EffectiveSession,
  type IsoWeekKey,
  type Session,
  type SessionDetail,
  type Sport,
  type TrainingState,
  type WorkoutType,
} from '@michaelsmithxyz/training-model';

/** Day of the ISO week, where 0 is Monday and 6 is Sunday. */
export type DayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const DAY_INDEXES: readonly DayIndex[] = [0, 1, 2, 3, 4, 5, 6];

type PerDay<T> = readonly [T, T, T, T, T, T, T];

export const SPORT_NAMES: Readonly<Record<Sport, string>> = {
  run: 'Run',
  strength: 'Strength',
  cross_train: 'Cross-train',
};

/** One session of a day with its detail rows and the values it counts as. */
export interface SessionView {
  readonly session: Session;
  readonly planned: SessionDetail | null;
  readonly actual: SessionDetail | null;
  readonly effective: EffectiveSession;
}

/** A run whose actual distance differs from its plan, in miles. */
export interface Deviation {
  readonly plannedMiles: number | null;
  readonly actualMiles: number;
}

/** What a calendar day's cells show, plus the rows an edit to it needs. */
export interface DayView {
  readonly date: string;
  /** Every session of the day, ordered by position and then id. The cells show the first. */
  readonly sessions: readonly SessionView[];
  /** The position that puts a new session after the day's existing ones. */
  readonly nextPosition: number;
  readonly dayNote: string;
  /** The first session's effective workout type. */
  readonly typeId: string | null;
  /** The first session's sport, or null when the day has no session. */
  readonly sport: Sport | null;
  /** Whether the first session is skipped. */
  readonly skipped: boolean;
  readonly runCount: number;
  /**
   * The effective distance of the day's runs in miles, or their planned distance when every run is
   * skipped, so the cell can show what was skipped. Null when no run has a distance.
   */
  readonly miles: number | null;
  readonly allRunsSkipped: boolean;
  readonly deviations: readonly Deviation[];
  /** The first session's effective description, or the day note when the day has no session. */
  readonly description: string;
  /** Whether any session has notes, or the day note is hidden behind a session's description. */
  readonly hasNotes: boolean;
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
  const byDate = sessionsByDate(state.sessions);
  return Array.from({ length: isoWeeksInYear(year) }, (_, i) => {
    const week = { year, week: i + 1 };
    const next = weekView(state, byDate, week.week, isoWeekKey(week), mondayOf(week).getTime());
    const old = previous[i];
    return old && sameWeek(old, next) ? old : next;
  });
}

/**
 * Derives `count` consecutive weeks starting with the one whose Monday is `monday` (YYYY-MM-DD). A week
 * whose view is unchanged from the week with the same key in `previous` is returned as that same object.
 */
export function weekRange(
  state: TrainingState,
  monday: string,
  count: number,
  previous: ReadonlyMap<IsoWeekKey, WeekView>,
): WeekView[] {
  const byDate = sessionsByDate(state.sessions);
  const firstMs = Date.parse(`${monday}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const mondayMs = firstMs + i * 7 * DAY_MS;
    const week = isoWeekOf(new Date(mondayMs));
    const key = isoWeekKey(week);
    const next = weekView(state, byDate, week.week, key, mondayMs);
    const old = previous.get(key);
    return old && sameWeek(old, next) ? old : next;
  });
}

/** Derives the view of one day, for panels that show a single day outside the week rows. */
export function dayViewOn(state: TrainingState, date: string): DayView {
  return dayView(state, date, sessionsByDate(state.sessions).get(date) ?? []);
}

// The state replaces its sessions map on every session edit, so a map's grouping never goes stale.
const byDateCache = new WeakMap<ReadonlyMap<string, Session>, ReadonlyMap<string, readonly Session[]>>();

/**
 * Groups sessions by date, each day ordered by position and then id. Computed once per sessions map and shared
 * by every view of the same state.
 */
function sessionsByDate(sessions: ReadonlyMap<string, Session>): ReadonlyMap<string, readonly Session[]> {
  const cached = byDateCache.get(sessions);
  if (cached) {
    return cached;
  }
  const byDate = new Map<string, Session[]>();
  for (const session of sessions.values()) {
    const day = byDate.get(session.date);
    if (day) {
      day.push(session);
    } else {
      byDate.set(session.date, [session]);
    }
  }
  const sorted = new Map([...byDate].map(([date, day]) => [date, sortSessions(day)]));
  byDateCache.set(sessions, sorted);
  return sorted;
}

function sortSessions(sessions: readonly Session[]): Session[] {
  return sessions.toSorted((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function weekView(
  state: TrainingState,
  byDate: ReadonlyMap<string, readonly Session[]>,
  number: number,
  key: IsoWeekKey,
  mondayMs: number,
): WeekView {
  const day = (index: DayIndex): DayView => {
    const date = new Date(mondayMs + index * DAY_MS).toISOString().slice(0, 10);
    return dayView(state, date, byDate.get(date) ?? []);
  };
  const days = [day(0), day(1), day(2), day(3), day(4), day(5), day(6)] as const;
  let totalMeters = 0;
  for (const { sessions } of days) {
    for (const { session, effective } of sessions) {
      if (session.sport === 'run') {
        totalMeters += effective.distanceM ?? 0;
      }
    }
  }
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
  const views = sessions.map((session): SessionView => ({
    session,
    planned: state.details.get(detailKey(session.id, 'planned')) ?? null,
    actual: state.details.get(detailKey(session.id, 'actual')) ?? null,
    effective: effectiveSession(state, session),
  }));
  const runs = views.filter(({ session }) => session.sport === 'run');
  const allRunsSkipped = runs.length > 0 && runs.every(({ session }) => session.skipped);
  const meters = runs.map((run) => (allRunsSkipped ? run.planned?.distanceM : run.effective.distanceM) ?? null);
  const first = views[0];
  return {
    date,
    sessions: views,
    nextPosition: views.length === 0 ? 0 : Math.max(...sessions.map((s) => s.position)) + 1,
    dayNote,
    typeId: first?.effective.typeId ?? null,
    sport: first?.session.sport ?? null,
    skipped: first?.session.skipped ?? false,
    runCount: runs.length,
    miles: meters.every((m) => m === null) ? null : roundMiles(meters.reduce<number>((sum, m) => sum + (m ?? 0), 0)),
    allRunsSkipped,
    deviations: runs.flatMap(({ planned, actual }) => {
      const actualMeters = actual?.distanceM ?? null;
      const plannedMeters = planned?.distanceM ?? null;
      return actualMeters === null || actualMeters === plannedMeters
        ? []
        : [
            {
              plannedMiles: plannedMeters === null ? null : roundMiles(plannedMeters),
              actualMiles: roundMiles(actualMeters),
            },
          ];
    }),
    description: first ? (first.effective.description ?? '') : dayNote,
    hasNotes: views.some(({ session }) => session.notes !== '') || (first !== undefined && dayNote !== ''),
  };
}

/** Converts meters to miles, dropping the floating-point noise of the round trip through meters. */
export function roundMiles(meters: number): number {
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

/** Every other field of a day view derives from these rows, so equal rows mean an equal view. */
function sameDay(a: DayView, b: DayView): boolean {
  return (
    a.date === b.date &&
    a.dayNote === b.dayNote &&
    a.sessions.length === b.sessions.length &&
    a.sessions.every((view, i) => {
      const other = b.sessions[i];
      return (
        other !== undefined &&
        view.session === other.session &&
        view.planned === other.planned &&
        view.actual === other.actual
      );
    })
  );
}

/** Every ISO year that has a session or note, in ascending order. */
export function yearsWithData(state: TrainingState): number[] {
  const years = new Set<number>();
  for (const date of sessionsByDate(state.sessions).keys()) {
    years.add(isoYearOf(date));
  }
  for (const { date } of state.notes.values()) {
    years.add(isoYearOf(date));
  }
  return [...years].toSorted((a, b) => a - b);
}

/** The ISO year of a YYYY-MM-DD date, which differs from its calendar year only from Dec 29 through Jan 3. */
function isoYearOf(date: string): number {
  const monthDay = date.slice(5);
  return monthDay >= '01-04' && monthDay <= '12-28'
    ? Number(date.slice(0, 4))
    : isoWeekOf(new Date(`${date}T00:00:00Z`)).year;
}

/** The workout types a day's type picker offers. */
// The sheet's colors for the seeded workout types, keyed by type id.
const SHEET_COLORS: ReadonlyMap<string, string> = new Map([
  ['threshold', '#b7e1a1'],
  ['long', '#9fcbf6'],
  ['speed', '#ef9f86'],
  ['specific', '#f7d58e'],
  ['specific-speed', '#f2c9b8'],
  ['supportive-speed', '#f0c3d2'],
  ['specific-endurance', '#a9e0c9'],
  ['supportive-endurance', '#c3d9f3'],
  ['base', '#d3cdf2'],
  ['race', '#ef9fcb'],
]);

/** The color a workout type is painted: its own color, else the sheet's color for it, else white. */
export function typeColor(type: WorkoutType): string {
  return type.color ?? SHEET_COLORS.get(type.id) ?? '#ffffff';
}

export interface TypeChoices {
  readonly byId: ReadonlyMap<string, WorkoutType>;
  /** Non-archived, non-hidden types in sort order. */
  readonly options: readonly WorkoutType[];
  /** The hidden type (EASY) that the picker's blank option selects, or null if there is none. */
  readonly blankId: string | null;
}

export function typeChoices(types: ReadonlyMap<string, WorkoutType>): TypeChoices {
  const active = sortedTypes(types).filter((type) => type.archivedAt === null);
  return {
    byId: types,
    options: active.filter((type) => !type.hidden),
    blankId: active.find((type) => type.hidden)?.id ?? null,
  };
}

/** Workout types in picker order: by sort order, then name. */
export function sortedTypes(types: ReadonlyMap<string, WorkoutType>): WorkoutType[] {
  return [...types.values()].toSorted((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** Whether a day's workout type cell shows the type's name; hidden types and no type render blank. */
export function isVisibleType(choices: TypeChoices, typeId: string | null): typeId is string {
  return typeId !== null && choices.byId.get(typeId)?.hidden === false;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** The YYYY-MM-DD date `days` days after `date`, or before it when `days` is negative. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Formats a YYYY-MM-DD date as "Thursday, Dec 17". */
export function longDate(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[(day.getUTCDay() + 6) % 7]}, ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}`;
}

/** Names a session in tabs and headings: its workout type and distance for a run, else its sport. */
export function sessionLabel(choices: TypeChoices, { session, effective }: SessionView): string {
  if (session.sport !== 'run') {
    return SPORT_NAMES[session.sport];
  }
  const name = (effective.typeId === null ? undefined : choices.byId.get(effective.typeId)?.name) ?? 'Run';
  return effective.distanceM === null ? name : `${name} · ${formatDistance(roundMiles(effective.distanceM))}`;
}

/** A session's notes as the week's notes column lists them. */
export interface SessionNote {
  readonly date: string;
  readonly sessionId: string;
  /** The weekday and workout, such as "Thu · THRESHOLD". */
  readonly label: string;
  readonly notes: string;
}

/** The notes of every session in the week that has some, except strength sessions, in day and session order. */
export function weekSessionNotes(week: WeekView, choices: TypeChoices): SessionNote[] {
  return week.days.flatMap((day) =>
    day.sessions.flatMap(({ session, effective }) => {
      if (session.notes === '' || session.sport === 'strength') {
        return [];
      }
      const workout =
        session.sport === 'run'
          ? isVisibleType(choices, effective.typeId)
            ? (choices.byId.get(effective.typeId)?.name ?? 'Run')
            : 'Run'
          : SPORT_NAMES[session.sport];
      return [
        {
          date: day.date,
          sessionId: session.id,
          label: `${longDate(day.date).slice(0, 3)} · ${workout}`,
          notes: session.notes,
        },
      ];
    }),
  );
}

export type DayEdit =
  | { readonly field: 'typeId'; readonly value: string | null }
  | { readonly field: 'miles'; readonly value: number | null }
  | { readonly field: 'description'; readonly value: string };

/**
 * Maps an edit to a day's cells to model actions. On a day with no session, a type or distance
 * creates a session with a planned detail (taking over the day note as its description), and the
 * description edits the day note. On a day with a session, the edit applies to the first session as
 * `sessionEditActions` describes. The day's distance cell shows a total when it has several runs,
 * so callers must not send a `miles` edit for such a day.
 */
export function dayEditActions(
  day: DayView,
  edit: DayEdit,
  choices: TypeChoices,
  newSessionId: () => string,
): ActionBody[] {
  const [first] = day.sessions;
  if (first) {
    return sessionEditActions(first, edit, choices);
  }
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

/**
 * Maps an edit of one session's type, distance, or description to model actions. The edit changes the
 * detail whose value the session shows: the actual when it sets that field, else the plan. When that
 * leaves the session with nothing to show or record, the session is deleted instead.
 */
export function sessionEditActions(view: SessionView, edit: DayEdit, choices: TypeChoices): ActionBody[] {
  const { session, planned, actual, effective } = view;
  const shown =
    edit.field === 'typeId'
      ? effective.typeId
      : edit.field === 'miles'
        ? effective.distanceM === null
          ? null
          : roundMiles(effective.distanceM)
        : (effective.description ?? '');
  if (edit.value === shown) {
    return [];
  }
  const fields =
    edit.field === 'typeId'
      ? { typeId: edit.value }
      : edit.field === 'miles'
        ? { distanceM: edit.value === null ? null : milesToMeters(edit.value) }
        : { description: edit.value === '' ? null : edit.value };
  const column = edit.field === 'typeId' ? 'typeId' : edit.field === 'miles' ? 'distanceM' : 'description';
  const kind = (actual?.[column] ?? null) === null ? 'planned' : 'actual';
  const nextPlanned = kind === 'planned' ? { ...planned, ...fields } : planned;
  const nextActual = kind === 'actual' ? { ...actual, ...fields } : actual;
  const isEmpty =
    session.sport === 'run' &&
    !session.skipped &&
    session.notes === '' &&
    isBlankDetail(choices, nextPlanned) &&
    isBlankDetail(choices, nextActual);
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
