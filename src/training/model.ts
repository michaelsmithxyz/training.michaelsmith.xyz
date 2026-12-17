export const WORKOUT_TYPES = [
  'THRESHOLD',
  'LONG',
  'SPEED',
  'SPECIFIC',
  'SPECIFIC SPEED',
  'SUPPORTIVE SPEED',
  'SPECIFIC ENDURANCE',
  'SUPPORTIVE ENDURANCE',
  'BASE',
  'RACE',
  'REST',
] as const;

export type WorkoutType = (typeof WORKOUT_TYPES)[number];

/** Returns the workout type named by `value`, or null for an empty or unknown value. */
export function parseWorkoutType(value: string): WorkoutType | null {
  return WORKOUT_TYPES.find((type) => type === value) ?? null;
}

/** Day of the ISO week, where 0 is Monday and 6 is Sunday. */
export type DayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const DAY_INDEXES: readonly DayIndex[] = [0, 1, 2, 3, 4, 5, 6];

type PerDay<T> = readonly [T, T, T, T, T, T, T];

export interface DayEntry {
  readonly workout: WorkoutType | null;
  /** Distance in miles. */
  readonly distance: number | null;
  readonly note: string;
}

export interface WeekEntry {
  readonly days: PerDay<DayEntry>;
  readonly notes: string;
}

export interface IsoWeek {
  readonly year: number;
  readonly week: number;
}

export type IsoWeekKey = `${number}-W${string}`;

export interface TrainingLog {
  /** Entries keyed by ISO week; a missing key is an empty week. */
  readonly weeks: Readonly<Partial<Record<IsoWeekKey, WeekEntry>>>;
}

const EMPTY_DAY: DayEntry = { workout: null, distance: null, note: '' };

export const EMPTY_WEEK: WeekEntry = {
  days: [EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY, EMPTY_DAY],
  notes: '',
};

export function weekTotal(entry: WeekEntry): number {
  return entry.days.reduce((total, day) => total + (day.distance ?? 0), 0);
}

export function formatDistance(miles: number): string {
  // Round away floating-point noise such as 6.1 + 4.2 = 10.299999999999999.
  return `${Number(miles.toFixed(2))}mi`;
}

/**
 * Parses user-entered distance text such as "6", "6.5", or "6mi". Returns null for blank text
 * and undefined for text that is not a non-negative number.
 */
export function parseDistance(text: string): number | null | undefined {
  const trimmed = text.trim().replace(/\s*mi$/iu, '');
  if (trimmed === '') return null;
  const miles = Number(trimmed);
  return Number.isFinite(miles) && miles >= 0 ? miles : undefined;
}

// ISO week math. Dates are UTC midnights so local time zones and DST never shift a day.

const DAY_MS = 86_400_000;

export function isoWeekKey({ year, week }: IsoWeek): IsoWeekKey {
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Returns the ISO week containing `date`, which is read as a UTC calendar day. */
export function isoWeekOf(date: Date): IsoWeek {
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  // An ISO week belongs to the year that contains its Thursday.
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - mondayOffset + 3));
  const year = thursday.getUTCFullYear();
  const dayOfYear = (thursday.getTime() - Date.UTC(year, 0, 1)) / DAY_MS;
  return { year, week: Math.floor(dayOfYear / 7) + 1 };
}

/** Returns the UTC midnight of the Monday that starts `week`. */
export function mondayOf({ year, week }: IsoWeek): Date {
  // January 4 always falls in ISO week 1.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1Monday = jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * DAY_MS;
  return new Date(week1Monday + (week - 1) * 7 * DAY_MS);
}

export function addWeeks(week: IsoWeek, count: number): IsoWeek {
  return isoWeekOf(new Date(mondayOf(week).getTime() + count * 7 * DAY_MS));
}

/** Returns 52 or 53, the number of ISO weeks in `year`. */
export function isoWeeksInYear(year: number): number {
  // December 28 always falls in the last ISO week of its year.
  return isoWeekOf(new Date(Date.UTC(year, 11, 28))).week;
}

/** Formats a UTC date as MM/DD/YYYY. */
export function formatUsDate(date: Date): string {
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${mm}/${dd}/${date.getUTCFullYear()}`;
}

export type TrainingLogAction =
  | { type: 'updateDay'; week: IsoWeekKey; day: DayIndex; patch: Partial<DayEntry> }
  | { type: 'updateWeekNotes'; week: IsoWeekKey; notes: string };

/**
 * Applies an edit to the log. Only the edited week's entry gets a new object, so memoized week
 * rows for other weeks skip re-rendering.
 */
export function trainingLogReducer(log: TrainingLog, action: TrainingLogAction): TrainingLog {
  switch (action.type) {
    case 'updateDay': {
      const entry = log.weeks[action.week] ?? EMPTY_WEEK;
      const days: [...PerDay<DayEntry>] = [...entry.days];
      days[action.day] = { ...days[action.day], ...action.patch };
      return { ...log, weeks: { ...log.weeks, [action.week]: { ...entry, days } } };
    }
    case 'updateWeekNotes': {
      const entry = log.weeks[action.week] ?? EMPTY_WEEK;
      return { ...log, weeks: { ...log.weeks, [action.week]: { ...entry, notes: action.notes } } };
    }
  }
}
