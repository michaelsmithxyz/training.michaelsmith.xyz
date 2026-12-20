/**
 * Parses user-entered time such as "45" (minutes), "45:30" (minutes and seconds), or "1:02:30" into
 * seconds. Returns null for blank text and undefined for text that is not a valid time.
 */
export function parseDuration(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  if (/^\d+$/u.test(trimmed)) {
    return Number(trimmed) * 60;
  }
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/u.exec(trimmed);
  if (!match) {
    return undefined;
  }
  const [, hours = '0', minutes = '0', seconds = '0'] = match;
  // With an hour part, minutes are a clock field and must stay under 60.
  if (Number(seconds) >= 60 || (match[1] !== undefined && Number(minutes) >= 60)) {
    return undefined;
  }
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

/** Formats seconds as m:ss, or h:mm:ss from an hour up. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.round(totalSeconds);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const ss = String(seconds % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
