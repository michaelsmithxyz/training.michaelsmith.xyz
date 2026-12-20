import { isoWeeksInYear, mondayOf } from '@michaelsmithxyz/training-model';

import { longDate } from './view.ts';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const DAY_MS = 86_400_000;

export interface JumpTarget {
  readonly label: string;
  /** The day to go to, as YYYY-MM-DD. */
  readonly date: string;
}

/**
 * Lists the days a command palette query can mean, relative to `today` (YYYY-MM-DD): "today", "this
 * week", a weekday name in the current week, a week number of the current year ("week 12", "w12"),
 * or a date ("12/3", "12/3/25", "dec 3", "3 dec", "2026-12-03"). Prefixes match, so "t" lists today,
 * this week, Tuesday, and Thursday. A date without a year falls in the current year.
 */
export function jumpTargets(query: string, today: string): JumpTarget[] {
  const q = query.trim().toLowerCase().replaceAll(/\s+/gu, ' ');
  if (q === '') {
    return [];
  }
  const year = Number(today.slice(0, 4));
  const monday = addDays(today, -dayIndex(today));
  const targets: JumpTarget[] = [];
  if ('today'.startsWith(q)) {
    targets.push({ label: 'Today', date: today });
  }
  if ('this week'.startsWith(q) || (q.length > 1 && 'week'.startsWith(q))) {
    targets.push({ label: 'This week', date: today });
  }
  DAY_NAMES.forEach((name, i) => {
    if (name.toLowerCase().startsWith(q)) {
      targets.push({ label: `${name} this week`, date: addDays(monday, i) });
    }
  });
  const week = /^w(?:ee)?k? ?(\d{1,2})$/u.exec(q)?.[1];
  if (week !== undefined && Number(week) >= 1 && Number(week) <= isoWeeksInYear(year)) {
    const date = mondayOf({ year, week: Number(week) })
      .toISOString()
      .slice(0, 10);
    targets.push({ label: `Week ${Number(week)}`, date });
  }
  const date = parseDate(q, year);
  if (date !== null) {
    targets.push({
      label: date.slice(0, 4) === String(year) ? longDate(date) : `${longDate(date)}, ${date.slice(0, 4)}`,
      date,
    });
  }
  return targets;
}

function parseDate(q: string, currentYear: number): string | null {
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(q);
  if (match) {
    return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  match = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/u.exec(q);
  if (match) {
    const [, month, day, y] = match;
    return validDate(
      y === undefined ? currentYear : y.length === 2 ? 2000 + Number(y) : Number(y),
      Number(month),
      Number(day),
    );
  }
  match = /^([a-z]+)\.? (\d{1,2})(?:,? (\d{4}))?$/u.exec(q) ?? /^(\d{1,2}) ([a-z]+)\.?(?: (\d{4}))?$/u.exec(q);
  if (match) {
    const [, a = '', b = '', y] = match;
    const [name, day] = /^\d/u.test(a) ? [b, a] : [a, b];
    const month = name.length >= 3 ? MONTHS.findIndex((m) => m.toLowerCase().startsWith(name)) + 1 : 0;
    return month === 0 ? null : validDate(y === undefined ? currentYear : Number(y), month, Number(day));
  }
  return null;
}

function validDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}

function dayIndex(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function addDays(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}
