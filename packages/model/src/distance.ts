export const METERS_PER_MILE = 1609.344;

export function milesToMeters(miles: number): number {
  return miles * METERS_PER_MILE;
}

export function metersToMiles(meters: number): number {
  return meters / METERS_PER_MILE;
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
  if (trimmed === '') {
    return null;
  }
  const miles = Number(trimmed);
  return Number.isFinite(miles) && miles >= 0 ? miles : undefined;
}
