import {
  isoWeekOf,
  milesToMeters,
  parseDistance,
  type Note,
  type Session,
  type SessionDetail,
} from '@michaelsmithxyz/training-model';

import { parseCsv } from './csv.ts';

/** One week block of a year tab, with the sheet's own computed total from its `Σ` row. */
export interface SheetWeek {
  /** The week's Monday as YYYY-MM-DD. */
  readonly monday: string;
  /** N from the block's `Week N` label. */
  readonly number: number;
  /** The `Σ` row in miles, or null when that cell does not parse. */
  readonly totalMiles: number | null;
}

export type ReviewKind = 'dayNote' | 'duration' | 'type' | 'distance' | 'total' | 'date' | 'layout';

/** A cell the parser imported with a guess or ignored, for a person to check. */
export interface ReviewItem {
  /** A1-style reference into the parsed CSV, such as `F22`. */
  readonly cell: string;
  readonly kind: ReviewKind;
  /** The trimmed cell text. */
  readonly text: string;
  readonly message: string;
}

export interface YearTab {
  readonly sessions: readonly Session[];
  /** One planned detail per session. */
  readonly details: readonly SessionDetail[];
  readonly notes: readonly Note[];
  readonly weeks: readonly SheetWeek[];
  /** Names from the tab's Settings Workouts list in sheet order, without REST. */
  readonly workoutTypeNames: readonly string[];
  readonly review: readonly ReviewItem[];
}

/** Workout type ids seeded by the api's first migration. */
export const SEEDED_TYPE_IDS: ReadonlySet<string> = new Set([
  'easy',
  'threshold',
  'long',
  'speed',
  'specific',
  'specific-speed',
  'supportive-speed',
  'specific-endurance',
  'supportive-endurance',
  'base',
  'race',
]);

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const NOTES_COLUMN = 8;
const SETTINGS_COLUMN = 9;
const DAY_MS = 86_400_000;

/** Maps a sheet workout type name such as `SPECIFIC SPEED` to its workout type id (`specific-speed`). */
export function workoutTypeId(name: string): string {
  return name.trim().toLowerCase().replaceAll(/\s+/gu, '-');
}

/**
 * Parses the CSV export of one year tab. Each `Week N` block becomes sessions with planned details, a week
 * note, and day notes; cells that needed a guess or did not fit the layout are listed in `review`. Throws
 * when the header row is not a year tab's.
 */
export function parseYearTab(csv: string): YearTab {
  const rows = parseCsv(csv);
  const cell = (row: number, column: number) => (rows[row]?.[column] ?? '').trim();

  if (DAYS.some((day, index) => cell(0, index + 1) !== day)) {
    throw new Error(`Row 1 is not a year tab header: ${JSON.stringify(rows[0] ?? [])}`);
  }

  const sessions: Session[] = [];
  const details: SessionDetail[] = [];
  const notes: Note[] = [];
  const weeks: SheetWeek[] = [];
  const review: ReviewItem[] = [];
  const flag = (row: number, column: number, kind: ReviewKind, message: string) => {
    review.push({ cell: `${String.fromCodePoint(65 + column)}${row + 1}`, kind, text: cell(row, column), message });
  };

  let previousMonday: number | null = null;
  let row = 1;
  while (row < rows.length) {
    const label = /^Week (\d+)$/u.exec(cell(row, 0));
    if (label === null) {
      if (rows[row]?.slice(0, SETTINGS_COLUMN).some((text) => text.trim() !== '') === true) {
        flag(row, 0, 'layout', 'Ignored a row outside any Week block');
      }
      row += 1;
      continue;
    }
    const [typeRow, distanceRow, descriptionRow] = [row, row + 1, row + 2];
    row += 3;

    const monday = blockMonday(cell(descriptionRow, 0), previousMonday);
    if (monday.problem !== undefined) {
      flag(descriptionRow, 0, 'date', monday.problem);
    }
    if (monday.ms === null) {
      continue;
    }
    previousMonday = monday.ms;
    const mondayDate = isoDate(monday.ms);
    const number = Number(label[1]);
    if (isoWeekOf(new Date(monday.ms)).week !== number) {
      flag(typeRow, 0, 'date', `Week ${number} starts on ${mondayDate}, which is in a different ISO week`);
    }

    const totalText = /^Σ\s*(.*)$/u.exec(cell(distanceRow, 0));
    const totalMiles = totalText === null ? null : (parseDistance(totalText[1] ?? '') ?? null);
    if (totalMiles === null) {
      flag(distanceRow, 0, 'total', 'Expected a Σ total such as "Σ 40mi"');
    }
    weeks.push({ monday: mondayDate, number, totalMiles });

    const weekNote = cell(typeRow, NOTES_COLUMN);
    if (weekNote !== '') {
      notes.push({ scope: 'week', date: mondayDate, body: weekNote });
    }
    for (const otherRow of [distanceRow, descriptionRow]) {
      if (cell(otherRow, NOTES_COLUMN) !== '') {
        flag(otherRow, NOTES_COLUMN, 'layout', 'Ignored text below the week note');
      }
    }

    let weekMiles = 0;
    for (const [day, dayName] of DAYS.entries()) {
      const column = day + 1;
      const date = isoDate(monday.ms + day * DAY_MS);
      const typeName = cell(typeRow, column);
      const distanceText = cell(distanceRow, column);
      const description = cell(descriptionRow, column);

      let miles = parseDistance(distanceText);
      if (miles === undefined) {
        flag(distanceRow, column, 'distance', `Imported ${dayName}'s session without a distance`);
        miles = null;
      }

      let durationS: number | null = null;
      if (typeName === '' && distanceText === '') {
        if (description === '') {
          continue;
        }
        if (!DURATION.test(description)) {
          notes.push({ scope: 'day', date, body: description });
          flag(descriptionRow, column, 'dayNote', `Imported as a day note on ${date}`);
          continue;
        }
        durationS = parseDuration(description);
        if (durationS === null) {
          flag(descriptionRow, column, 'duration', 'Imported as a time-based run without a total duration');
        }
      }

      if (typeName === 'REST' && miles === null) {
        if (description !== '') {
          notes.push({ scope: 'day', date, body: description });
        }
        continue;
      }
      let typeId = typeName === '' ? 'easy' : workoutTypeId(typeName);
      if (typeName === 'REST') {
        flag(typeRow, column, 'type', 'REST with a distance imported as an easy run');
        typeId = 'easy';
      } else if (!SEEDED_TYPE_IDS.has(typeId)) {
        flag(typeRow, column, 'type', `Workout type "${typeId}" is not seeded`);
      }

      const id = sessionId(date, 0);
      sessions.push({ id, date, position: 0, sport: 'run', skipped: false, notes: '' });
      details.push({
        sessionId: id,
        kind: 'planned',
        typeId,
        distanceM: miles === null ? null : milesToMeters(miles),
        durationS,
        description: description === '' ? null : description,
        source: 'sheet',
        externalId: null,
      });
      weekMiles += miles ?? 0;
    }

    if (totalMiles !== null && Math.abs(weekMiles - totalMiles) > 0.005) {
      flag(distanceRow, 0, 'total', `The week's sessions add up to ${Number(weekMiles.toFixed(2))}mi`);
    }
  }

  return { sessions, details, notes, weeks, workoutTypeNames: settingsWorkouts(rows), review };
}

/** Matches text that mentions minutes or seconds, such as `25' jog` or `6x200 w/ 30”`. */
const DURATION = /\d\s*['’′"”″]/u;

/**
 * Returns the total seconds of a time-based prescription built from amounts like `8’`, `1’30”`, or `45″`,
 * each optionally followed by a word such as `jog`, joined with `+` and repeated with `Nx(...)`, as in
 * `3x(8’ jog + 1’ walk)`. Returns null for any other text.
 */
function parseDuration(text: string): number | null {
  const repeat = /\s*(\d+)\s*x\s*\(/uy;
  const amount = /\s*(\d+(?:\.\d+)?)\s*(?:(['’′])|["”″])/uy;
  const label = /\s*[a-z][a-z ]*/iuy;
  let index = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = index;
    const result = pattern.exec(text);
    if (result !== null) {
      index = pattern.lastIndex;
    }
    return result;
  };

  const sum = (): number | null => {
    let total = 0;
    do {
      const term = parseTerm();
      if (term === null) {
        return null;
      }
      total += term;
    } while (match(/\s*\+/uy) !== null);
    return total;
  };
  const parseTerm = (): number | null => {
    const repeated = match(repeat);
    if (repeated !== null) {
      const inner = sum();
      return inner === null || match(/\s*\)/uy) === null ? null : Number(repeated[1]) * inner;
    }
    let seconds: number | null = null;
    for (let part = match(amount); part !== null; part = match(amount)) {
      seconds = (seconds ?? 0) + Number(part[1]) * (part[2] === undefined ? 1 : 60);
    }
    if (seconds !== null) {
      match(label);
    }
    return seconds;
  };

  const total = sum();
  match(/\s*/uy);
  return total === null || index !== text.length ? null : Math.round(total);
}

/**
 * Reads the Monday from a block's date cell (MM/DD/YYYY). When the cell is not a valid Monday, falls back to
 * a week after the previous block's Monday, or to null for the first block. `problem` explains any fallback
 * or a gap in the sequence.
 */
function blockMonday(text: string, previous: number | null): { ms: number | null; problem?: string } {
  const expected = previous === null ? null : previous + 7 * DAY_MS;
  const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/u.exec(text);
  const ms = parts === null ? Number.NaN : Date.UTC(Number(parts[3]), Number(parts[1]) - 1, Number(parts[2]));
  const valid = !Number.isNaN(ms) && formatCellDate(ms) === text && new Date(ms).getUTCDay() === 1;
  if (!valid) {
    return expected === null
      ? { ms: null, problem: 'Skipped the week: expected a Monday as MM/DD/YYYY' }
      : { ms: expected, problem: `Expected a Monday as MM/DD/YYYY; used ${isoDate(expected)}` };
  }
  if (expected !== null && ms !== expected) {
    return { ms, problem: `Expected ${isoDate(expected)} a week after the previous block` };
  }
  return { ms };
}

function formatCellDate(ms: number): string {
  const [year, month, day] = isoDate(ms).split('-');
  return `${month}/${day}/${year}`;
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Builds a UUIDv7-shaped id from the session's date and position: the timestamp is the date's UTC midnight,
 * the 12-bit field after the version holds the position, and the remaining bits are zero. Parsing the same
 * tab twice yields the same ids.
 */
function sessionId(date: string, position: number): string {
  const time = Date.parse(date).toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7${position.toString(16).padStart(3, '0')}-8000-000000000000`;
}

/** Reads the names below `Workouts` in the Settings columns (J and K), which may skip rows. */
function settingsWorkouts(rows: readonly (readonly string[])[]): string[] {
  const start = rows.findIndex((row) => row[SETTINGS_COLUMN]?.trim() === 'Workouts');
  if (start === -1) {
    return [];
  }
  return rows
    .slice(start + 1)
    .flatMap((row) => row.slice(SETTINGS_COLUMN, SETTINGS_COLUMN + 2).map((name) => name.trim()))
    .filter((name) => name !== '' && name !== 'REST');
}
