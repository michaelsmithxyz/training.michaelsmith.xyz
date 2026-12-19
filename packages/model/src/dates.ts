// ISO week math. Dates are UTC midnights so local time zones and DST never shift a day.

export interface IsoWeek {
  readonly year: number;
  readonly week: number;
}

export type IsoWeekKey = `${number}-W${string}`;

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
