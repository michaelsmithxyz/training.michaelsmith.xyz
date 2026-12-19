import type { IsoWeekKey } from '@michaelsmithxyz/training-model';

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
